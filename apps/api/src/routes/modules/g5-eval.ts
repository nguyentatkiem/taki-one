/**
 * G5 · M29 Kiểm thử chất lượng AI (đặc tả mục 12; AC32, AC36).
 * GET /eval/datasets: 30 ca đề xuất; chưa có lần chạy → "Chưa chạy", KHÔNG có phần trăm. POST /eval-runs chạy THẬT engine trong app.
 * Kết quả chỉ lưu trạng thái, mã nguồn, số đếm, latency (không lưu văn bản trả lời). Nguồn ngoài quyền người xem được che khi hiển thị.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { ANSWER_STATUS, DomainError, EVAL_STATE } from "@taki/contracts";
import { newId } from "@taki/domain";
import { iso, sendOk } from "../../http";
import { aclSnapshot, decideFor, loadDocuments } from "../../lib/access";
import { lite, membersLite } from "../../lib/common";
import { withIdempotency } from "../../lib/idempotency";
import { nextCode, policyEpoch } from "../../lib/serving";
import { ENGINE_NOTE, MODEL_CONFIG, POLICY_VERSION, RETRIEVER_VERSION } from "../../lib/g5-engine";
import { THRESHOLD_LABELS, THRESHOLDS, caseRelevantToBundle, runCases, summarize, type BundleScope, type EvalCaseRow } from "../../lib/g5-eval";
import type { Ctx } from "../../context";
import type { ServerDeps } from "../../server";

const VIEW_PERMS = ["eval.run", "bundle.manage", "bundle.activate", "health.read"] as const;

interface RunRow { id: string; code: string; dataset_ids: string[]; dataset_versions: Record<string, number>; retriever_version: string; model_config: string; bundle_version: string | null; policy_version: string; thresholds: unknown; state: string; totals: any; started_by: string; started_at: Date; finished_at: Date | null }
interface ResultRow { id: string; run_id: string; case_id: string; passed: boolean; actual_status: string; expected_sources: string[]; actual_sources: string[]; leaked_sources: string[]; unsupported_claims: number; failure_reasons: string[]; latency_ms: number; cost_estimate_vnd: number; created_at: Date }

/** Nhãn nguồn (version hoặc document id) cho người xem; nguồn ngoài quyền xem không lộ mã/tiêu đề. */
async function sourceLabeler(ctx: Ctx, ids: string[]) {
  const vers = ids.length ? await ctx.q<{ id: string; document_id: string; label: string }>("SELECT id, document_id, label FROM document_versions WHERE id = ANY($1)", [ids]) : [];
  const docIds = [...new Set([...vers.map((v) => v.document_id), ...ids.filter((i) => i.startsWith("doc_"))])];
  const docs = docIds.length ? await loadDocuments(ctx, "d.id = ANY($1)", [docIds]) : [];
  const snap = await aclSnapshot(ctx);
  return (id: string): { id: string; label: string; hidden: boolean } => {
    const v = vers.find((x) => x.id === id);
    const d = docs.find((x) => x.id === (v?.document_id ?? id));
    if (!d || !decideFor(snap, [ctx.principal], d, "read").allowed) return { id: "an", label: "Nguồn ngoài phạm vi xem của bạn", hidden: true };
    return { id, label: v ? `${d.code} ${v.label}` : d.code, hidden: false };
  };
}

/** Lý do thất bại có thể chứa id nguồn: thay bằng nhãn theo quyền người xem. */
function maskReasons(reasons: string[], label: (id: string) => { label: string }): string[] {
  return reasons.map((s) => s.replace(/\b(ver|doc)_[A-Za-z0-9_]+\b/g, (m) => label(m).label));
}

export async function register(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/eval/datasets", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...VIEW_PERMS);
    const datasets = await ctx.q<{ id: string; code: string; name: string; category: string; dataset_version: number; description: string }>("SELECT id, code, name, category, dataset_version, description FROM eval_datasets ORDER BY code");
    const cases = await ctx.q<EvalCaseRow>("SELECT id, dataset_id, code, title, principal_member_id, agent_id, question, setup, expected_status, expected_sources, forbidden_sources, mandatory, notes FROM eval_cases ORDER BY code");
    const runs = await ctx.q<RunRow>("SELECT id, code, dataset_ids, dataset_versions, retriever_version, model_config, bundle_version, policy_version, thresholds, state, totals, started_by, started_at, finished_at FROM eval_runs ORDER BY started_at DESC LIMIT 20");
    const lastFull = runs.find((r) => r.state === "completed" && !r.bundle_version) ?? null;
    const results = lastFull ? await ctx.q<ResultRow>("SELECT id, run_id, case_id, passed, actual_status, expected_sources, actual_sources, leaked_sources, unsupported_claims, failure_reasons, latency_ms, cost_estimate_vnd, created_at FROM eval_case_results WHERE run_id = $1", [lastFull.id]) : [];
    const label = await sourceLabeler(ctx, [...new Set(cases.flatMap((c) => [...c.expected_sources, ...c.forbidden_sources]).concat(results.flatMap((r) => [...r.actual_sources, ...r.leaked_sources])))]);
    const people = await membersLite(ctx, [...cases.map((c) => c.principal_member_id), ...runs.map((r) => r.started_by)]);
    const agents = new Map((await ctx.q<{ id: string; name: string }>("SELECT id, name FROM agents")).map((a) => [a.id, a.name]));
    const out = datasets.map((d) => {
      const cs = cases.filter((c) => c.dataset_id === d.id);
      const rs = results.filter((r) => cs.some((c) => c.id === r.case_id));
      const ran = Boolean(lastFull && lastFull.dataset_ids.includes(d.id) && rs.length);
      return {
        ...d, case_count: cs.length, mandatory_count: cs.filter((c) => c.mandatory).length,
        state: ran ? "completed" : "not_run", state_label: ran ? EVAL_STATE.completed.label : EVAL_STATE.not_run.label,
        // Chưa chạy: KHÔNG có tỷ lệ (null), không phần trăm giả (AC36)
        measured: ran ? { run_id: lastFull!.id, run_code: lastFull!.code, finished_at: iso(lastFull!.finished_at), passed: rs.filter((r) => r.passed).length, total: rs.length, leaks: rs.reduce((n, r) => n + r.leaked_sources.length, 0) } : null,
        pass_rate: ran ? rs.filter((r) => r.passed).length / rs.length : null,
        cases: cs.map((c) => {
          const r = rs.find((x) => x.case_id === c.id) ?? null;
          return {
            id: c.id, code: c.code, title: c.title, question: c.question, principal: lite(people, c.principal_member_id), agent: c.agent_id ? { id: c.agent_id, name: agents.get(c.agent_id) ?? c.agent_id } : null,
            expected_status: c.expected_status, expected_status_label: ANSWER_STATUS[c.expected_status]?.label ?? c.expected_status, expected_sources: c.expected_sources.map(label), forbidden_sources: c.forbidden_sources.map(label), mandatory: c.mandatory, notes: c.notes, setup: c.setup,
            result: r ? { passed: r.passed, actual_status: r.actual_status, actual_status_label: ANSWER_STATUS[r.actual_status]?.label ?? r.actual_status, actual_sources: r.actual_sources.map(label), leaked_sources: r.leaked_sources.map(label), unsupported_claims: r.unsupported_claims, failure_reasons: maskReasons(r.failure_reasons, label), latency_ms: r.latency_ms, cost_vnd: r.cost_estimate_vnd } : null
          };
        })
      };
    });
    return sendOk(reply, {
      datasets: out, total_cases: cases.length, state: lastFull ? "completed" : "not_run", state_label: lastFull ? EVAL_STATE.completed.label : EVAL_STATE.not_run.label,
      last_run: lastFull ? { id: lastFull.id, code: lastFull.code, finished_at: iso(lastFull.finished_at), totals: lastFull.totals } : null,
      runs: runs.map((r) => ({ id: r.id, code: r.code, state: r.state, state_label: EVAL_STATE[r.state]?.label ?? r.state, bundle_version: r.bundle_version, started_at: iso(r.started_at), finished_at: iso(r.finished_at), started_by: lite(people, r.started_by), totals: r.totals ? { cases: r.totals.cases, passed: r.totals.passed, gate_passed: r.totals.gate_passed } : null })),
      thresholds: { ...THRESHOLDS, items: THRESHOLD_LABELS },
      engine: { model_config: MODEL_CONFIG, retriever_version: RETRIEVER_VERSION, note: ENGINE_NOTE },
      separation_note: "Bộ 30 ca kiểm thử AI tách khỏi 40 ca nghiệm thu sản phẩm (AC01-AC40); không cộng gộp để báo cáo chất lượng",
      can_run: ctx.has("eval.run")
    }, ctx.meta({ as_of: ctx.nowIso(), completeness: "complete" }));
  });

  /** Chạy THẬT engine trong app cho từng ca (principal của ca; agent của ca/gói; setup.simulate_revoked qua extraRevoked). */
  app.post("/api/v1/eval-runs", async (req, reply) =>
    withIdempotency(req, reply, "POST /eval-runs", async () => {
      const ctx = req.ctx;
      ctx.require("eval.run");
      const body = z.strictObject({ dataset_ids: z.array(z.string().max(80)).max(10).optional(), bundle_id: z.string().max(80).optional(), bundle_version_no: z.number().int().min(1).optional() }).parse(req.body ?? {});
      const datasets = await ctx.q<{ id: string; code: string; dataset_version: number }>("SELECT id, code, dataset_version FROM eval_datasets ORDER BY code");
      const chosen = body.dataset_ids?.length ? datasets.filter((d) => body.dataset_ids!.includes(d.id) || body.dataset_ids!.includes(d.code)) : datasets;
      if (!chosen.length) throw new DomainError("VALIDATION_FAILED", "Chọn ít nhất một bộ kiểm thử", { fieldErrors: { dataset_ids: "Không có bộ hợp lệ" } });
      let bundle: (BundleScope & { code: string; version_no: number }) | null = null;
      if (body.bundle_id) {
        const b = (await ctx.q<{ id: string; code: string; agent_id: string; current_version_no: number }>("SELECT id, code, agent_id, current_version_no FROM knowledge_bundles WHERE id = $1 OR code = $1", [body.bundle_id]))[0];
        if (!b) throw new DomainError("NOT_FOUND", "Không có gói này");
        const vno = body.bundle_version_no ?? (await ctx.q<{ n: number }>("SELECT max(version_no)::int AS n FROM bundle_versions WHERE bundle_id = $1", [b.id]))[0].n;
        const v = (await ctx.q<{ id: string; version_no: number; sources: { document_id: string; version_id: string }[] }>("SELECT id, version_no, sources FROM bundle_versions WHERE bundle_id = $1 AND version_no = $2", [b.id, vno]))[0];
        if (!v) throw new DomainError("NOT_FOUND", "Không có phiên bản manifest này");
        bundle = { version_id: v.id, agent_id: b.agent_id, documentIds: v.sources.map((s) => s.document_id), pinned: new Map(v.sources.map((s) => [s.document_id, s.version_id])), code: b.code, version_no: v.version_no };
      }
      const allCases = await ctx.q<EvalCaseRow>("SELECT id, dataset_id, code, title, principal_member_id, agent_id, question, setup, expected_status, expected_sources, forbidden_sources, mandatory, notes FROM eval_cases WHERE dataset_id = ANY($1) ORDER BY code", [chosen.map((d) => d.id)]);
      const cases = bundle ? allCases.filter((c) => caseRelevantToBundle(c, bundle!)) : allCases;
      const epoch = await policyEpoch({ query: async (s, p) => ({ rows: await ctx.q(s, p) }) });
      const runId = newId("evr");
      const code = await ctx.tx(async (q) => {
        const c = await nextCode(q, ctx.tenant.id, "EVR");
        await q.query("INSERT INTO eval_runs (id, tenant_id, code, dataset_ids, dataset_versions, retriever_version, model_config, bundle_version, policy_version, thresholds, state, totals, started_by, started_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'running',NULL,$11,$12)", [runId, ctx.tenant.id, c, chosen.map((d) => d.id), JSON.stringify(Object.fromEntries(chosen.map((d) => [d.code, d.dataset_version]))), RETRIEVER_VERSION, MODEL_CONFIG, bundle?.version_id ?? null, `${POLICY_VERSION}#epoch${epoch}`, JSON.stringify(THRESHOLDS), ctx.member.id, ctx.nowIso()]);
        await ctx.audit(q, { action: "eval.started", object_type: "eval_run", object_id: runId, summary: `${c}: ${cases.length} ca${bundle ? ` cho ${bundle.code} v${bundle.version_no}` : ""}` });
        return c;
      });
      let runs;
      try {
        runs = await runCases(ctx, cases, bundle);
      } catch (e) {
        await ctx.tx(async (q) => {
          await q.query("UPDATE eval_runs SET state = 'failed', finished_at = $2, totals = $3 WHERE id = $1", [runId, ctx.nowIso(), JSON.stringify({ error: String((e as Error)?.message ?? e).slice(0, 300) })]);
          await ctx.audit(q, { action: "eval.failed", object_type: "eval_run", object_id: runId, summary: `${code} lỗi khi chạy` });
        });
        throw e;
      }
      const totals = summarize(runs, datasets);
      await ctx.tx(async (q) => {
        for (const r of runs) await q.query("INSERT INTO eval_case_results (id, tenant_id, run_id, case_id, passed, actual_status, expected_sources, actual_sources, leaked_sources, unsupported_claims, failure_reasons, latency_ms, cost_estimate_vnd, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,0,$13)", [newId("ecr"), ctx.tenant.id, runId, r.case.id, r.grade.passed, r.grade.actual_status, r.grade.expected_sources, r.grade.actual_sources, r.grade.leaked_sources, r.grade.unsupported_claims, r.grade.failure_reasons, Math.round(r.latency_ms), ctx.nowIso()]);
        await q.query("UPDATE eval_runs SET state = 'completed', totals = $2, finished_at = $3 WHERE id = $1", [runId, JSON.stringify(totals), ctx.nowIso()]);
        await ctx.audit(q, { action: "eval.completed", object_type: "eval_run", object_id: runId, summary: `${code}: ${totals.passed}/${totals.cases} ca đạt · rò rỉ bắt buộc ${totals.leaks_mandatory} · ngưỡng ${totals.gate_passed ? "đạt" : "chưa đạt"} (engine demo tất định)` });
        await ctx.outbox(q, { aggregate_type: "eval_run", aggregate_id: runId, type: "EvalRunCompleted", payload: { run_id: runId, bundle_version: bundle?.version_id ?? null, gate_passed: totals.gate_passed } });
      });
      ctx.emit({ to: "tenant", type: "eval.updated", data: { id: runId } });
      if (bundle) ctx.emit({ to: "tenant", type: "bundle.updated", data: { id: bundle.version_id } });
      return { status: 201, body: { data: { id: runId, code, state: "completed", totals, bundle_version: bundle?.version_id ?? null }, meta: ctx.meta({ as_of: ctx.nowIso() }) } };
    }, { required: true })
  );

  app.get("/api/v1/eval-runs/:id", async (req, reply) => {
    const ctx = req.ctx;
    ctx.requireAny(...VIEW_PERMS);
    const { id } = req.params as { id: string };
    const run = (await ctx.q<RunRow>("SELECT id, code, dataset_ids, dataset_versions, retriever_version, model_config, bundle_version, policy_version, thresholds, state, totals, started_by, started_at, finished_at FROM eval_runs WHERE id = $1 OR code = $1", [id]))[0];
    if (!run) throw new DomainError("NOT_FOUND");
    const results = await ctx.q<ResultRow & { code: string; title: string; question: string; expected_status: string; mandatory: boolean; dataset_id: string }>("SELECT r.id, r.run_id, r.case_id, r.passed, r.actual_status, r.expected_sources, r.actual_sources, r.leaked_sources, r.unsupported_claims, r.failure_reasons, r.latency_ms, r.cost_estimate_vnd, r.created_at, c.code, c.title, c.question, c.expected_status, c.mandatory, c.dataset_id FROM eval_case_results r JOIN eval_cases c ON c.id = r.case_id WHERE r.run_id = $1 ORDER BY c.code", [run.id]);
    const label = await sourceLabeler(ctx, [...new Set(results.flatMap((r) => [...r.expected_sources, ...r.actual_sources, ...r.leaked_sources]))]);
    const people = await membersLite(ctx, [run.started_by]);
    return sendOk(reply, {
      id: run.id, code: run.code, state: run.state, state_label: EVAL_STATE[run.state]?.label ?? run.state, dataset_versions: run.dataset_versions, retriever_version: run.retriever_version, model_config: run.model_config, bundle_version: run.bundle_version, policy_version: run.policy_version, thresholds: run.thresholds, totals: run.totals,
      started_by: lite(people, run.started_by), started_at: iso(run.started_at), finished_at: iso(run.finished_at), engine_note: ENGINE_NOTE,
      results: results.map((r) => ({ case_id: r.case_id, code: r.code, title: r.title, question: r.question, dataset_id: r.dataset_id, mandatory: r.mandatory, expected_status: r.expected_status, passed: r.passed, actual_status: r.actual_status, actual_status_label: ANSWER_STATUS[r.actual_status]?.label ?? r.actual_status, expected_sources: r.expected_sources.map(label), actual_sources: r.actual_sources.map(label), leaked_sources: r.leaked_sources.map(label), unsupported_claims: r.unsupported_claims, failure_reasons: maskReasons(r.failure_reasons, label), latency_ms: r.latency_ms, cost_vnd: r.cost_estimate_vnd }))
    }, ctx.meta({ as_of: iso(run.finished_at) ?? ctx.nowIso() }));
  });
}
