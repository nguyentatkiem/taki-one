import { AdapterError } from '@tva/adapters';
import { DomainError } from '../../errors';
import { hashObject } from '../../hash';
import { redact } from '../audit';
import { resolveCapability } from '../connections';
import { releaseCost, reserveCost, settleCost } from '../costs';
import { one, q, type Db } from '../db';

/**
 * Kiểm thử skill (đặc tả mục 08): điều kiện máy kiểm tra được thì kiểm tra xác định;
 * rubric AI chỉ hỗ trợ đánh giá và được gắn nhãn.
 */
const SCHEMA_TYPES = ['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'];

export function skillVersionHash(v: {
  input_schema: unknown; output_schema: unknown; instructions: unknown; decision_rules: unknown; required_capabilities: unknown; quality_rubric: unknown; test_cases: unknown;
}): string {
  return hashObject({
    input_schema: v.input_schema ?? {}, output_schema: v.output_schema ?? {}, instructions: v.instructions ?? '', decision_rules: v.decision_rules ?? [],
    required_capabilities: v.required_capabilities ?? [], quality_rubric: v.quality_rubric ?? {}, test_cases: v.test_cases ?? [],
  });
}

/** Kiểm tra một JSON Schema có hợp lệ ở mức tập con hỗ trợ (type, properties, required, items, enum). */
export function validateJsonSchema(schema: unknown, path = '$'): string[] {
  const errs: string[] = [];
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return [`${path}: schema phải là object`];
  const s = schema as Record<string, unknown>;
  if (s.type !== undefined) {
    const types = Array.isArray(s.type) ? s.type : [s.type];
    for (const t of types) if (!SCHEMA_TYPES.includes(String(t))) errs.push(`${path}.type: "${String(t)}" không hợp lệ`);
  }
  if (s.properties !== undefined) {
    if (!s.properties || typeof s.properties !== 'object' || Array.isArray(s.properties)) errs.push(`${path}.properties phải là object`);
    else for (const [k, v] of Object.entries(s.properties as Record<string, unknown>)) errs.push(...validateJsonSchema(v, `${path}.properties.${k}`));
  }
  if (s.required !== undefined) {
    if (!Array.isArray(s.required) || s.required.some((x) => typeof x !== 'string')) errs.push(`${path}.required phải là mảng chuỗi`);
    else if (s.properties && typeof s.properties === 'object') {
      for (const r of s.required as string[]) if (!(r in (s.properties as object))) errs.push(`${path}.required: "${r}" không có trong properties`);
    }
  }
  if (s.items !== undefined) errs.push(...validateJsonSchema(s.items, `${path}.items`));
  if (s.enum !== undefined && !Array.isArray(s.enum)) errs.push(`${path}.enum phải là mảng`);
  for (const k of ['minLength', 'maxLength', 'minItems', 'maxItems', 'minimum', 'maximum']) {
    if (s[k] !== undefined && typeof s[k] !== 'number') errs.push(`${path}.${k} phải là số`);
  }
  return errs;
}

function typeOf(v: unknown): string {
  if (v === null) return 'null';
  if (Array.isArray(v)) return 'array';
  if (typeof v === 'number') return Number.isInteger(v) ? 'integer' : 'number';
  return typeof v;
}

/** Validator đơn giản cho tập con JSON Schema: trả danh sách lỗi theo đường dẫn. */
export function validateAgainstSchema(value: unknown, schema: any, path = '$'): string[] {
  if (!schema || typeof schema !== 'object') return [];
  const errs: string[] = [];
  if (schema.type) {
    const types: string[] = Array.isArray(schema.type) ? schema.type : [schema.type];
    const t = typeOf(value);
    const ok = types.some((x) => x === t || (x === 'number' && t === 'integer'));
    if (!ok) return [`${path}: cần kiểu ${types.join('|')}, nhận ${t}`];
  }
  if (schema.enum && Array.isArray(schema.enum) && !schema.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(value))) errs.push(`${path}: giá trị ngoài danh sách cho phép`);
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) errs.push(`${path}: ngắn hơn ${schema.minLength} ký tự`);
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) errs.push(`${path}: dài hơn ${schema.maxLength} ký tự`);
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) errs.push(`${path}: nhỏ hơn ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && value > schema.maximum) errs.push(`${path}: lớn hơn ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) errs.push(`${path}: ít hơn ${schema.minItems} phần tử`);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) errs.push(`${path}: nhiều hơn ${schema.maxItems} phần tử`);
    if (schema.items) value.forEach((it, i) => errs.push(...validateAgainstSchema(it, schema.items, `${path}[${i}]`)));
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const r of schema.required ?? []) if (obj[r] === undefined || obj[r] === null) errs.push(`${path}.${r}: thiếu trường bắt buộc`);
    for (const [k, sub] of Object.entries(schema.properties ?? {})) if (obj[k] !== undefined) errs.push(...validateAgainstSchema(obj[k], sub, `${path}.${k}`));
  }
  return errs;
}

function getPath(obj: unknown, path?: string): unknown {
  if (!path) return obj;
  return path.split('.').reduce<unknown>((o, k) => (o && typeof o === 'object' ? (o as Record<string, unknown>)[k] : undefined), obj);
}

export type CheckResult = { type: string; path?: string; passed: boolean; message: string };

export function runChecks(output: unknown, checks: { type: string; path?: string; value?: unknown }[]): CheckResult[] {
  return checks.map((c) => {
    const v = getPath(output, c.path);
    const text = typeof v === 'string' ? v : JSON.stringify(v ?? '');
    switch (c.type) {
      case 'required_keys': {
        const keys = Array.isArray(c.value) ? (c.value as string[]) : [String(c.value ?? '')];
        const missing = keys.filter((k) => !v || typeof v !== 'object' || (v as Record<string, unknown>)[k] == null);
        return { type: c.type, path: c.path, passed: !missing.length, message: missing.length ? `Thiếu ${missing.join(', ')}` : 'Đủ trường' };
      }
      case 'contains':
        return { type: c.type, path: c.path, passed: text.toLowerCase().includes(String(c.value ?? '').toLowerCase()), message: `Chứa "${String(c.value)}"` };
      case 'not_contains':
        return { type: c.type, path: c.path, passed: !text.toLowerCase().includes(String(c.value ?? '').toLowerCase()), message: `Không chứa "${String(c.value)}"` };
      case 'regex': {
        let ok = false;
        try {
          ok = new RegExp(String(c.value ?? ''), 'iu').test(text);
        } catch {
          return { type: c.type, path: c.path, passed: false, message: 'Biểu thức regex không hợp lệ' };
        }
        return { type: c.type, path: c.path, passed: ok, message: `Khớp /${String(c.value)}/` };
      }
      case 'max_length':
        return { type: c.type, path: c.path, passed: text.length <= Number(c.value ?? 0), message: `Độ dài ${text.length} ≤ ${String(c.value)}` };
      case 'min_items':
        return { type: c.type, path: c.path, passed: Array.isArray(v) && v.length >= Number(c.value ?? 0), message: `Số phần tử ≥ ${String(c.value)}` };
      default:
        return { type: c.type, path: c.path, passed: false, message: 'Loại kiểm tra không hỗ trợ' };
    }
  });
}

export type CaseResult = {
  case_id: string;
  name: string;
  required: boolean;
  input: unknown;
  output: unknown;
  source: 'fixture' | 'provider' | 'mock' | 'none';
  duration_ms: number;
  cost_minor: number | null;
  currency: string | null;
  score: number | null;
  passed: boolean;
  status: 'passed' | 'failed' | 'error';
  errors: string[];
  checks: CheckResult[];
  rubric_ai: { status: 'skipped'; note: string };
};

/** Lỗi tĩnh của một phiên bản (schema, mẫu thử) trước khi chạy. */
export function staticErrors(v: { input_schema: unknown; output_schema: unknown; test_cases: unknown; instructions: string }): string[] {
  const errs = [...validateJsonSchema(v.input_schema, 'input_schema'), ...validateJsonSchema(v.output_schema, 'output_schema')];
  const cases = Array.isArray(v.test_cases) ? (v.test_cases as any[]) : [];
  if (!cases.length) errs.push('Chưa có mẫu kiểm thử nào');
  const ids = new Set<string>();
  for (const c of cases) {
    if (!c?.id || !c?.name) errs.push('Mẫu kiểm thử thiếu id hoặc tên');
    if (c?.id && ids.has(c.id)) errs.push(`Trùng id mẫu kiểm thử ${c.id}`);
    ids.add(c?.id);
    if (c?.input && v.input_schema) {
      const e = validateAgainstSchema(c.input, v.input_schema, `test_cases[${c.id}].input`);
      errs.push(...e);
    }
  }
  if (!v.instructions?.trim()) errs.push('Thiếu chỉ dẫn (instructions)');
  return errs;
}

/**
 * Chạy một lần kiểm thử: dùng fixture_output nếu có (không gọi nhà cung cấp),
 * ngược lại gọi capability generate_text (mock ở demo, gắn nhãn).
 */
export async function runSkillTestRun(db: Db, ws: string, testRunId: string): Promise<{ status: string; summary: unknown }> {
  const tr = await one<any>(db, `select * from skill_test_runs where id = $1 and workspace_id = $2`, [testRunId, ws]);
  if (!tr) throw new DomainError('not_found', 'Lần kiểm thử không tồn tại');
  if (['passed', 'failed', 'error'].includes(tr.status)) return { status: tr.status, summary: tr.summary };
  const v = await one<any>(db, `select sv.*, s.name as skill_name from skill_versions sv join skills s on s.id = sv.skill_id where sv.id = $1 and sv.workspace_id = $2`, [tr.skill_version_id, ws]);
  if (!v) throw new DomainError('not_found', 'Phiên bản skill không tồn tại');
  await q(db, `update skill_test_runs set status = 'running', started_at = coalesce(started_at, now()) where id = $1`, [testRunId]);

  const schemaErrors = [...validateJsonSchema(v.input_schema, 'input_schema'), ...validateJsonSchema(v.output_schema, 'output_schema')];
  const cases: any[] = Array.isArray(v.test_cases) ? v.test_cases : [];
  const results: CaseResult[] = [];
  let resolved: Awaited<ReturnType<typeof resolveCapability>> | null = null;
  let resolveError: string | null = null;

  for (const c of cases) {
    const started = Date.now();
    const r: CaseResult = {
      case_id: String(c.id), name: String(c.name ?? c.id), required: c.required !== false, input: c.input ?? {}, output: null, source: 'none',
      duration_ms: 0, cost_minor: null, currency: null, score: null, passed: false, status: 'error', errors: [], checks: [],
      rubric_ai: { status: 'skipped', note: 'Rubric AI chỉ hỗ trợ đánh giá, không thay kiểm tra xác định; chưa chấm ở lần này' },
    };
    const inputErr = v.input_schema ? validateAgainstSchema(c.input ?? {}, v.input_schema, 'input') : [];
    if (inputErr.length) {
      r.errors.push(...inputErr.map((e) => `Đầu vào mẫu sai schema: ${e}`));
      r.status = 'failed';
      r.duration_ms = Date.now() - started;
      results.push(r);
      continue;
    }
    if (c.fixture_output && typeof c.fixture_output === 'object') {
      r.output = c.fixture_output;
      r.source = 'fixture';
    } else {
      if (!resolved && !resolveError) {
        try {
          resolved = await resolveCapability(db, ws, 'generate_text');
        } catch (e) {
          resolveError = (e as Error).message;
        }
      }
      if (!resolved) {
        r.errors.push(`Không chạy được: ${resolveError}. Có thể thêm "đầu ra cố định" để kiểm tra hợp đồng.`);
        r.duration_ms = Date.now() - started;
        results.push(r);
        continue;
      }
      const { adapter, connection } = resolved;
      const est = adapter.estimate('generate_text', {});
      let reservation: string | null = null;
      try {
        reservation = (await reserveCost(db, { workspace_id: ws, amount_minor: est.amount_minor, currency: est.currency, provider: adapter.id, note: `Kiểm thử skill ${v.skill_name} v${v.version_number}` })).reservation_id;
        const prompt = [
          v.instructions,
          v.decision_rules?.length ? `Quy tắc:\n${(v.decision_rules as any[]).map((d) => `- Khi ${d.when}: ${d.then}`).join('\n')}` : '',
          `Đầu vào (JSON):\n${JSON.stringify(c.input ?? {})}`,
          'Trả về đúng JSON theo output_schema.',
        ].filter(Boolean).join('\n\n');
        const res = await adapter.invoke('generate_text', { prompt, json_schema: v.output_schema, ...(adapter.is_mock ? { mock_json: c.expected ?? null } : {}) }, { workspace_id: ws, connection, timeout_ms: 180_000 });
        await settleCost(db, reservation, { actual_minor: res.cost?.actual_minor ?? null, request_id: res.provider_request_id ?? null });
        reservation = null;
        let out: unknown = res.output?.json;
        if (out == null && typeof res.output?.text === 'string') {
          try {
            out = JSON.parse(res.output.text);
          } catch {
            out = res.output.text;
          }
        }
        r.output = out;
        r.source = adapter.is_mock ? 'mock' : 'provider';
        const cost = await one<{ s: number | null }>(db, `select sum(amount_minor)::bigint s from cost_ledger where workspace_id = $1 and request_id = $2 and entry_type = 'actual'`, [ws, res.provider_request_id ?? '']);
        r.cost_minor = cost?.s ?? res.cost?.actual_minor ?? null;
        r.currency = res.cost?.currency ?? est.currency;
      } catch (e) {
        if (reservation) {
          if (e instanceof AdapterError && e.kind === 'timeout') {
            /* giữ reservation để đối soát */
          } else await releaseCost(db, reservation, 'Kiểm thử skill lỗi, không phát sinh chi phí');
        }
        r.errors.push((e as Error).message);
        r.duration_ms = Date.now() - started;
        results.push(r);
        continue;
      }
    }
    const schemaErr = v.output_schema ? validateAgainstSchema(r.output, v.output_schema, 'output') : [];
    r.checks = [
      { type: 'output_schema', passed: !schemaErr.length, message: schemaErr.length ? schemaErr.slice(0, 5).join('; ') : 'Đầu ra đúng output_schema' },
      ...runChecks(r.output, c.checks ?? []),
    ];
    if (c.expected && typeof c.expected === 'object' && r.source !== 'mock') {
      const keys = Object.keys(c.expected);
      const missing = keys.filter((k) => (r.output as any)?.[k] == null);
      r.checks.push({ type: 'expected_keys', passed: !missing.length, message: missing.length ? `Thiếu so với mong đợi: ${missing.join(', ')}` : 'Có đủ các trường mong đợi' });
    }
    const passedN = r.checks.filter((x) => x.passed).length;
    r.score = Math.round((passedN / Math.max(1, r.checks.length)) * 100);
    r.passed = r.checks.every((x) => x.passed);
    r.status = r.passed ? 'passed' : 'failed';
    r.duration_ms = Date.now() - started;
    results.push(r);
  }

  const required = results.filter((r) => r.required);
  const summary = {
    total: results.length,
    passed: results.filter((r) => r.passed).length,
    failed: results.filter((r) => r.status === 'failed').length,
    errors: results.filter((r) => r.status === 'error').length,
    required_total: required.length,
    required_passed: required.filter((r) => r.passed).length,
    schema_valid: !schemaErrors.length,
    schema_errors: schemaErrors,
    used_mock: results.some((r) => r.source === 'mock'),
    tested_hash: v.hash ?? skillVersionHash(v),
    cost_minor: results.reduce((s, r) => s + (r.cost_minor ?? 0), 0),
  };
  const anyRequiredError = required.some((r) => r.status === 'error');
  const status = !cases.length ? 'error' : anyRequiredError ? 'error' : summary.schema_valid && required.every((r) => r.passed) ? 'passed' : 'failed';
  await q(db, `update skill_test_runs set status = $2, results = $3, summary = $4, finished_at = now() where id = $1`, [testRunId, status, JSON.stringify(redact(results)), JSON.stringify(summary)]);
  return { status, summary };
}

/** Phiên bản skill có đang được tham chiếu (agent config hoặc run đã chụp) không. */
export async function skillVersionReferences(db: Db, ws: string, versionId: string): Promise<{ agent_configs: number; runs: number }> {
  const a = await one<{ n: number }>(db, `select count(*)::int n from agent_config_versions where workspace_id = $1 and config->'skill_version_ids' ? $2`, [ws, versionId]);
  const r = await one<{ n: number }>(db, `select count(*)::int n from runs where workspace_id = $1 and config_snapshot->'skills' @> $2::jsonb`, [ws, JSON.stringify([{ id: versionId }])]);
  return { agent_configs: a!.n, runs: r!.n };
}
