/**
 * G1 · M06 nhập lead CSV hai bước (preview → commit theo import_batch_id) và xử lý trùng (AC03, AC26).
 * - Nhận nội dung văn bản + tên tệp + MIME + kích thước; chặn vượt import_max_mb / import_max_rows, MIME lạ, nội dung nhị phân hoặc script.
 * - Ô bắt đầu bằng ký tự công thức (=, +, -, @) ở trường chữ: dòng vào hàng kiểm tra, không thực thi; báo cáo lỗi xuất qua toCsv (chống công thức).
 * - Dòng lỗi có số dòng + lý do; ứng viên trùng không tự hợp nhất (mặc định bỏ qua, người duyệt chọn "vẫn tạo mới");
 *   commit chỉ dòng được duyệt; chạy lại commit không nhân đôi (khoá nguồn csv_import + batch:dòng); batch lỗi không ảnh hưởng batch khác.
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DomainError, zId, zVersion } from "@taki/contracts";
import { fold, newId, toCsv } from "@taki/domain";
import { sha256 } from "@taki/domain/hash";
import type { Queryable } from "@taki/db";
import type { ServerDeps } from "../../server";
import type { Ctx } from "../../context";
import { iso, pageOf, sendOk } from "../../http";
import { withIdempotency } from "../../lib/idempotency";
import { assertVersion, membersLite, lite } from "../../lib/common";
import { customerVisibilitySql, leadVisibilitySql } from "../../lib/access";
import { nextCode } from "../../lib/crm";
import { activeRuleSet, actorOfCtx, applyRouting, checkContact, clean, computeScore, contactCustomerSql, leadSearchText, planRouting, type G1Actor } from "./g1-shared";

const ALLOWED_MIME = new Set(["text/csv", "application/csv", "text/plain", "application/vnd.ms-excel", "text/x-csv", ""]);
export const IMPORT_FIELDS = ["full_name", "org_name", "title", "email", "phone", "region", "need", "product", "kind", "external_ref"] as const;
type ImportField = (typeof IMPORT_FIELDS)[number];
export const IMPORT_FIELD_LABELS: Record<ImportField, string> = { full_name: "Họ tên", org_name: "Tổ chức", title: "Chức danh", email: "Email", phone: "Điện thoại", region: "Địa bàn", need: "Nhu cầu", product: "Sản phẩm", kind: "Loại lead", external_ref: "Mã tham chiếu nguồn" };
const ALIASES: Record<ImportField, string[]> = {
  full_name: ["ho ten", "ho va ten", "ten", "name", "full name", "full_name", "fullname", "khach hang", "ten khach hang", "nguoi lien he"],
  org_name: ["cong ty", "to chuc", "doanh nghiep", "org", "org_name", "company", "ten cong ty"],
  title: ["chuc danh", "chuc vu", "title", "vi tri"],
  email: ["email", "e-mail", "thu dien tu", "mail"],
  phone: ["dien thoai", "so dien thoai", "sdt", "phone", "mobile", "so dt"],
  region: ["khu vuc", "dia ban", "tinh thanh", "region", "city", "thanh pho", "tinh"],
  need: ["nhu cau", "need", "ghi chu", "ghi chu nhu cau", "mo ta"],
  product: ["san pham", "san pham quan tam", "product", "product_sku", "khoa hoc", "goi"],
  kind: ["loai", "kind", "loai lead", "loai khach"],
  external_ref: ["ma", "ma dang ky", "external_id", "ma tham chieu"]
};
const TEXT_FIELDS: ImportField[] = ["full_name", "org_name", "title", "region", "need"];

const zDefaults = z.strictObject({ kind: z.enum(["b2c", "b2b"]).optional(), product_interest: zId.nullable().optional(), campaign_id: zId.nullable().optional(), team_id: zId.nullable().optional(), route: z.boolean().optional() });
const zPreview = z.strictObject({
  file_name: z.string().trim().min(1).max(200),
  mime: z.string().max(100).default(""),
  size_bytes: z.number().int().min(0).max(1024 * 1024 * 1024),
  content: z.string().max(12 * 1024 * 1024),
  mapping: z.record(z.string().max(120), z.union([z.enum(IMPORT_FIELDS), z.literal("ignore")])).optional(),
  defaults: zDefaults.optional()
});

/** CSV theo RFC 4180 (dấu phẩy hoặc chấm phẩy, ô có ngoặc kép, xuống dòng CRLF). Không thực thi gì trong nội dung. */
export function parseCsv(text: string): string[][] {
  const s = text.replace(/^﻿/, "");
  const first = s.split(/\r?\n/, 1)[0] ?? "";
  const delim = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ";" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQ = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQ) {
      if (ch === '"') {
        if (s[i + 1] === '"') { cell += '"'; i++; } else inQ = false;
      } else cell += ch;
    } else if (ch === '"' && cell === "") inQ = true;
    else if (ch === delim) { row.push(cell); cell = ""; }
    else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && s[i + 1] === "\n") i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell !== "" || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ""));
}

export function autoMapping(headers: string[]): Record<string, ImportField | "ignore"> {
  const out: Record<string, ImportField | "ignore"> = {};
  const used = new Set<string>();
  for (const h of headers) {
    const f = fold(h).replace(/[_]+/g, " ").trim();
    const hit = (Object.keys(ALIASES) as ImportField[]).find((k) => !used.has(k) && (ALIASES[k].includes(f) || ALIASES[k].includes(f.replace(/\s+/g, "_"))));
    out[h] = hit ?? "ignore";
    if (hit) used.add(hit);
  }
  return out;
}

const looksFormula = (v: string) => /^[=@]/.test(v) || /^[+-][^\d\s]/.test(v) || /^[\t\r]/.test(v);

function canSeeBatch(ctx: Ctx, b: { created_by: string }): boolean {
  return b.created_by === ctx.member.id || ctx.scope === "tenant";
}

async function loadBatch(ctx: Ctx, id: string) {
  ctx.require("lead.import");
  const b = (await ctx.q<any>("SELECT * FROM import_batches WHERE id = $1", [id]))[0];
  if (!b || !canSeeBatch(ctx, b)) throw new DomainError("NOT_FOUND");
  return b;
}

function batchDto(b: any, members: Map<string, any>) {
  return {
    id: b.id, file_name: b.file_name, mime: b.mime, size_bytes: b.size_bytes, content_hash: b.content_hash, status: b.status, reject_reason: b.reject_reason, mapping: b.mapping ?? {}, defaults: b.defaults ?? {},
    total_rows: b.total_rows, valid_rows: b.valid_rows, error_rows: b.error_rows, duplicate_rows: b.duplicate_rows, committed_rows: b.committed_rows,
    created_by: lite(members, b.created_by), created_at: iso(b.created_at), committed_by: lite(members, b.committed_by), committed_at: iso(b.committed_at), version: b.version
  };
}

/** Giải các ứng viên trùng đã lưu theo quyền HIỆN TẠI của người xem: chỉ lộ mã/tên bản ghi đọc được. */
async function resolveDuplicates(ctx: Ctx, rows: any[]): Promise<Map<number, any>> {
  const leadIds = [...new Set(rows.flatMap((r) => (r.duplicate_of?.type === "lead" ? r.duplicate_of.ids ?? [] : [])))];
  const contactIds = [...new Set(rows.flatMap((r) => (r.duplicate_of?.type === "contact" ? r.duplicate_of.ids ?? [] : [])))];
  let leads = new Map<string, any>();
  if (leadIds.length && (ctx.has("lead.read") || ctx.scope === "shared_only")) {
    const p: unknown[] = [leadIds];
    leads = new Map((await ctx.q<any>(`SELECT l.id, l.code, l.full_name, l.org_name FROM leads l WHERE l.id = ANY($1) AND ${leadVisibilitySql(ctx, "l", p)}`, p)).map((x) => [x.id, x]));
  }
  let contacts = new Map<string, any>();
  if (contactIds.length && ctx.has("customer.read")) {
    const p: unknown[] = [contactIds];
    contacts = new Map((await ctx.q<any>(`SELECT y.id, y.display_name, cu.code, cu.id AS customer_id FROM (SELECT c.id, c.display_name, ${contactCustomerSql("c")} AS customer_id FROM contacts c WHERE c.id = ANY($1)) y JOIN customers cu ON cu.id = y.customer_id WHERE ${customerVisibilitySql(ctx, "cu", p)}`, p)).map((x) => [x.id, x]));
  }
  const out = new Map<number, any>();
  for (const r of rows) {
    const d = r.duplicate_of;
    if (!d) continue;
    if (d.type === "row") { out.set(r.row_no, { type: "row", row_no: d.row_no, match_on: d.match_on, label: `Trùng dòng ${d.row_no} trong cùng tệp`, visible: [], hidden_count: 0 }); continue; }
    const ids: string[] = d.ids ?? [];
    const vis = d.type === "lead" ? ids.filter((i) => leads.has(i)).map((i) => ({ id: i, code: leads.get(i).code, name: leads.get(i).full_name ?? leads.get(i).org_name, href: `/leads/${i}` })) : ids.filter((i) => contacts.has(i)).map((i) => ({ id: i, code: contacts.get(i).code, name: contacts.get(i).display_name, href: `/customers/${contacts.get(i).customer_id}` }));
    const hidden = ids.length - vis.length;
    out.set(r.row_no, { type: d.type, match_on: d.match_on, shared_contact: Boolean(d.shared_contact), visible: vis, hidden_count: hidden, label: vis.length ? `Trùng ${d.match_on === "phone" ? "điện thoại" : "email"} với ${vis.map((v) => v.code).join(", ")}${hidden ? ` và ${hidden} bản ghi ngoài phạm vi của bạn` : ""}` : `Trùng ${d.match_on === "phone" ? "điện thoại" : "email"} với ${hidden} bản ghi ngoài phạm vi của bạn` });
  }
  return out;
}

function rowDto(r: any, dups: Map<number, any>, leadCodes: Map<string, string>) {
  return { row_no: r.row_no, data: r.data, normalized: r.normalized, status: r.status, errors: r.errors ?? [], duplicate: dups.get(r.row_no) ?? null, decision: r.decision, lead_id: r.lead_id ?? null, lead_code: r.lead_id ? leadCodes.get(r.lead_id) ?? null : null };
}

async function createImportedLead(q: Queryable, a: G1Actor, ctx: Ctx, batch: any, r: any, rs: any): Promise<{ id: string; created: boolean; owner_id: string | null }> {
  const n = r.normalized ?? {};
  const defaults = batch.defaults ?? {};
  const ext = `${batch.id}:${r.row_no}`;
  const existing = (await q.query<{ id: string }>("SELECT id FROM leads WHERE source_system = 'csv_import' AND external_id = $1", [ext])).rows[0];
  if (existing) return { id: existing.id, created: false, owner_id: null };
  const id = newId("lead");
  const code = await nextCode(q, ctx.tenant.id, "LD");
  const kind = n.kind ?? defaults.kind ?? (n.org_name ? "b2b" : "b2c");
  const product = n.product_interest ?? defaults.product_interest ?? null;
  const base = { kind, source: "csv", product_interest: product, need: n.need ?? null, region: n.region ?? null, qualification: {}, engagement: {}, status: "new" };
  const sc = computeScore(base, rs);
  const campaign = defaults.campaign_id ?? null;
  const touch = campaign ? { campaign_id: campaign, source: "csv", medium: null, at: a.now } : null;
  const ins = await q.query<{ id: string }>(
    `INSERT INTO leads (id, tenant_id, code, kind, full_name, org_name, title, email, email_norm, phone, phone_norm, phone_raw, region, source, source_system, external_id, raw_source_ref, captured_at, received_at, created_by, import_batch_id,
       need, product_interest, team_id, owner_id, status, qualification, score, score_fit, score_engagement, score_version, score_reasons, score_missing, scored_at, engagement, is_test, utm, utm_norm, campaign_id, first_touch, last_touch, search_text, created_at, updated_at, version)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,'csv','csv_import',$14,$15,$16,$16,$17,$18,$19,$20,$21,NULL,'new','{}'::jsonb,$22,$23,$24,$25,$26,$27,$28,'{}'::jsonb,false,'{}'::jsonb,'{}'::jsonb,$29,$30,$30,$31,$16,$16,1)
     ON CONFLICT (tenant_id, source_system, external_id) WHERE external_id IS NOT NULL DO NOTHING RETURNING id`,
    [id, ctx.tenant.id, code, kind, n.full_name ?? null, n.org_name ?? null, n.title ?? null, n.email ?? null, n.email_norm ?? null, n.phone ?? null, n.phone_norm ?? null, n.phone_raw ?? null, n.region ?? null, ext, `import/${batch.id}#${r.row_no}`, a.now, batch.created_by, batch.id,
      n.need ?? null, product, defaults.team_id ?? null, sc?.score ?? null, sc?.fit ?? null, sc?.engagement ?? null, sc?.version ?? null, JSON.stringify(sc?.reasons ?? []), JSON.stringify(sc?.missing ?? []), sc ? a.now : null, campaign, touch ? JSON.stringify(touch) : null,
      leadSearchText({ code, full_name: n.full_name, org_name: n.org_name, email: n.email, phone_norm: n.phone_norm, phone_raw: n.phone_raw })]
  );
  if (!ins.rows.length) {
    const ex = (await q.query<{ id: string }>("SELECT id FROM leads WHERE source_system = 'csv_import' AND external_id = $1", [ext])).rows[0];
    return { id: ex.id, created: false, owner_id: null };
  }
  await q.query("INSERT INTO lead_events (id, tenant_id, lead_id, source_system, external_id, outcome, payload_ref, payload_redacted, payload_expires_at, received_at, correlation_id) VALUES ($1,$2,$3,'csv_import',$4,'created',$5,$6,NULL,$7,$8)", [newId("lev"), ctx.tenant.id, id, ext, `import/${batch.id}#${r.row_no}`, JSON.stringify({ batch_id: batch.id, row_no: r.row_no, file_name: batch.file_name }), a.now, ctx.traceId]);
  if (campaign) await q.query("INSERT INTO touchpoints (id, tenant_id, lead_id, customer_id, campaign_id, kind, utm, utm_norm, occurred_at, source_system) VALUES ($1,$2,$3,NULL,$4,'csv_import','{}'::jsonb,'{}'::jsonb,$5,'csv_import')", [newId("tp"), ctx.tenant.id, id, campaign, a.now]);
  if (r.status === "duplicate" && r.duplicate_of?.type === "lead") {
    for (const other of r.duplicate_of.ids ?? []) await q.query("INSERT INTO duplicate_candidates (id, tenant_id, object_type, a_id, b_id, match_on, confidence, shared_contact, status, note, created_at) VALUES ($1,$2,'lead',$3,$4,$5,'medium',$6,'open',$7,$8) ON CONFLICT (tenant_id, object_type, a_id, b_id) DO NOTHING", [newId("dup"), ctx.tenant.id, other, id, r.duplicate_of.match_on === "email" ? "email" : "phone", Boolean(r.duplicate_of.shared_contact), `Nhập CSV ${batch.file_name} dòng ${r.row_no}: người duyệt chọn tạo lead mới; không tự hợp nhất`, a.now]);
  }
  let owner: string | null = null;
  if (defaults.route !== false) {
    const plan = await planRouting(q, { kind, product_interest: product, region: n.region ?? null, source: "csv", phone_norm: n.phone_norm ?? null, email_norm: n.email_norm ?? null }, a.now, a.tz);
    owner = (await applyRouting(q, a, { id, code }, plan)).owner_id;
  } else {
    await q.query("UPDATE leads SET queue_reason = 'Nhập CSV không chạy chia tự động: chờ trưởng nhóm phân công', duty_member_id = (SELECT lead_member_id FROM teams WHERE id = $2) WHERE id = $1", [id, defaults.team_id ?? null]);
  }
  await ctx.outbox(q, { aggregate_type: "lead", aggregate_id: id, aggregate_version: 1, type: "LeadCaptured", payload: { lead_id: id, source_system: "csv_import", external_id: ext, import_batch_id: batch.id } });
  return { id, created: true, owner_id: owner };
}

export async function registerImportRoutes(app: FastifyInstance, _deps: ServerDeps) {
  app.get("/api/v1/imports", async (req, reply) => {
    const ctx = req.ctx;
    ctx.require("lead.import");
    const rows = await ctx.q<any>(`SELECT * FROM import_batches ${ctx.scope === "tenant" ? "" : "WHERE created_by = $1"} ORDER BY created_at DESC LIMIT 50`, ctx.scope === "tenant" ? [] : [ctx.member.id]);
    const members = await membersLite(ctx, rows.flatMap((r) => [r.created_by, r.committed_by]));
    return sendOk(reply, rows.map((b) => batchDto(b, members)), ctx.meta({ as_of: ctx.nowIso() }));
  });

  app.post("/api/v1/imports/preview", async (req, reply) =>
    withIdempotency(req, reply, "POST /imports/preview", async () => {
      const ctx = req.ctx;
      ctx.require("lead.import");
      const b = zPreview.parse(req.body ?? {});
      const maxMb = Number(ctx.setting("import_max_mb", 5));
      const maxRows = Number(ctx.setting("import_max_rows", 5000));
      const bytes = Buffer.byteLength(b.content, "utf8");
      const size = Math.max(bytes, b.size_bytes);
      const hash = `sha256:${sha256(b.content)}`;
      const a = actorOfCtx(ctx);
      const reject = async (reason: string): Promise<never> => {
        const bid = newId("imp");
        await ctx.tx(async (q) => {
          await q.query("INSERT INTO import_batches (id, tenant_id, file_name, mime, size_bytes, content_hash, status, reject_reason, mapping, defaults, total_rows, valid_rows, error_rows, duplicate_rows, committed_rows, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,'rejected',$7,'{}'::jsonb,$8,0,0,0,0,0,$9,$10,1)",
            [bid, ctx.tenant.id, b.file_name, b.mime || null, Math.min(size, 2_000_000_000), hash, reason, JSON.stringify(b.defaults ?? {}), ctx.member.id, a.now]);
          await ctx.audit(q, { action: "import.reject", object_type: "import_batch", object_id: bid, summary: `Chặn tệp nhập ${b.file_name}: ${reason}`, outcome: "denied" });
        });
        ctx.emit({ to: [ctx.member.id], type: "import.updated", data: { id: bid } });
        throw new DomainError("IMPORT_REJECTED", reason, { context: { batch_id: bid, reason } });
      };
      if (!/\.csv$/i.test(b.file_name)) await reject("Chỉ nhận tệp .csv (xuất từ Excel/Google Sheets dạng CSV UTF-8)");
      if (!ALLOWED_MIME.has(b.mime.toLowerCase())) await reject(`Kiểu tệp ${b.mime} không được phép; chỉ nhận CSV`);
      if (size > maxMb * 1024 * 1024) await reject(`Tệp vượt giới hạn ${maxMb} MB của doanh nghiệp`);
      if (/\u0000/.test(b.content) || (b.content.match(/[\u0001-\u0008\u000E-\u001F]/g)?.length ?? 0) > 5) await reject("Tệp chứa dữ liệu nhị phân, không phải CSV văn bản");
      if (/<\s*script\b|<\?php|<\s*iframe\b|javascript\s*:|<\s*object\b|<\s*embed\b/i.test(b.content)) await reject("Tệp chứa nội dung dạng script/HTML; đã chặn để kiểm tra, không xử lý");
      const table = parseCsv(b.content);
      if (table.length < 2) await reject("Tệp không có dòng dữ liệu (cần dòng tiêu đề và ít nhất một dòng)");
      const headers = table[0].map((h) => h.trim());
      const dataRows = table.slice(1);
      if (dataRows.length > maxRows) await reject(`Tệp có ${dataRows.length} dòng, vượt giới hạn ${maxRows} dòng mỗi lần nhập`);
      const mapping = { ...autoMapping(headers), ...(b.mapping ?? {}) };
      const mapped = new Set(Object.values(mapping));
      if ((!mapped.has("full_name") && !mapped.has("org_name")) || (!mapped.has("phone") && !mapped.has("email"))) {
        throw new DomainError("VALIDATION_FAILED", "Chưa ánh xạ đủ cột bắt buộc: cần Họ tên hoặc Tổ chức, và Điện thoại hoặc Email", { fieldErrors: { mapping: "Thiếu cột bắt buộc" }, context: { headers, mapping, fields: IMPORT_FIELDS.map((f) => ({ key: f, label: IMPORT_FIELD_LABELS[f] })) } });
      }
      const defaults = b.defaults ?? {};
      if (defaults.campaign_id && !(await ctx.q("SELECT 1 FROM campaigns WHERE id = $1", [defaults.campaign_id])).length) throw new DomainError("VALIDATION_FAILED", "Chiến dịch không hợp lệ", { fieldErrors: { "defaults.campaign_id": "Không tìm thấy" } });
      if (defaults.team_id && !(await ctx.q("SELECT 1 FROM teams WHERE id = $1", [defaults.team_id])).length) throw new DomainError("VALIDATION_FAILED", "Đội không hợp lệ", { fieldErrors: { "defaults.team_id": "Không tìm thấy" } });
      const products = await ctx.q<any>("SELECT id, sku, name FROM products");
      const productOf = (v: string | null) => {
        if (!v) return null;
        const f = fold(v);
        return products.find((p) => p.id === v || fold(p.sku) === f || fold(p.name) === f)?.id ?? undefined;
      };
      const colOf = (field: ImportField) => headers.findIndex((h) => mapping[h] === field);
      const get = (r: string[], field: ImportField) => {
        const i = colOf(field);
        return i >= 0 ? (r[i] ?? "").trim() : "";
      };
      // Chuẩn hoá + lỗi từng dòng
      const parsed = dataRows.map((r, idx) => {
        const rowNo = idx + 1;
        const data: Record<string, string> = Object.fromEntries(headers.map((h, i) => [h || `cot_${i + 1}`, (r[i] ?? "").slice(0, 1000)]));
        const errors: { field: string; message: string }[] = [];
        for (const f of TEXT_FIELDS) if (looksFormula(get(r, f))) errors.push({ field: f, message: "Ô bắt đầu bằng ký tự công thức (=, +, -, @): đã chặn để kiểm tra, không thực thi" });
        const cc = checkContact(get(r, "phone"), get(r, "email"));
        for (const [f, m] of Object.entries(cc.field_errors)) errors.push({ field: f, message: m });
        if (!cc.has_valid) errors.push({ field: "contact", message: "Thiếu phương thức liên hệ hợp lệ (điện thoại hoặc email)" });
        const fullName = clean(get(r, "full_name"), 200);
        const orgName = clean(get(r, "org_name"), 200);
        if (!fullName && !orgName) errors.push({ field: "full_name", message: "Thiếu họ tên hoặc tên tổ chức" });
        const prodRaw = get(r, "product");
        const product = productOf(prodRaw || null);
        if (prodRaw && product === undefined) errors.push({ field: "product", message: `Không nhận ra sản phẩm "${prodRaw.slice(0, 60)}"` });
        const kindRaw = fold(get(r, "kind"));
        const kind = kindRaw ? (["b2b", "doanh nghiep", "to chuc"].includes(kindRaw) ? "b2b" : ["b2c", "ca nhan"].includes(kindRaw) ? "b2c" : null) : null;
        const normalized = { kind: kind ?? defaults.kind ?? (orgName ? "b2b" : "b2c"), full_name: fullName, org_name: orgName, title: clean(get(r, "title"), 120), email: cc.email, email_norm: cc.email_norm, phone: cc.phone, phone_norm: cc.phone_norm, phone_raw: cc.phone_raw, region: clean(get(r, "region"), 80), need: clean(get(r, "need"), 1000), product_interest: product ?? null, external_ref: clean(get(r, "external_ref"), 120) };
        return { rowNo, data, normalized, errors };
      });
      // Trùng trong tệp + trùng với lead/người liên hệ đã có trong doanh nghiệp (chỉ gợi ý, không tự hợp nhất)
      const phones = [...new Set(parsed.map((p) => p.normalized.phone_norm).filter(Boolean))] as string[];
      const emails = [...new Set(parsed.map((p) => p.normalized.email_norm?.toLowerCase()).filter(Boolean))] as string[];
      const exLeads = phones.length || emails.length ? await ctx.q<any>("SELECT id, phone_norm, lower(email_norm) AS email_norm FROM leads WHERE merged_into_id IS NULL AND status <> 'merged' AND (phone_norm = ANY($1) OR lower(email_norm) = ANY($2))", [phones, emails]) : [];
      const exContacts = phones.length || emails.length ? await ctx.q<any>("SELECT id, phone_norm, lower(email_norm) AS email_norm, phone_shared FROM contacts WHERE merged_into_id IS NULL AND (phone_norm = ANY($1) OR lower(email_norm) = ANY($2))", [phones, emails]) : [];
      const seenPhone = new Map<string, number>();
      const seenEmail = new Map<string, number>();
      const rows = parsed.map((p) => {
        const n = p.normalized;
        let dup: any = null;
        if (!p.errors.length) {
          const em = n.email_norm?.toLowerCase() ?? null;
          if (n.phone_norm && seenPhone.has(n.phone_norm)) dup = { type: "row", row_no: seenPhone.get(n.phone_norm), match_on: "phone" };
          else if (em && seenEmail.has(em)) dup = { type: "row", row_no: seenEmail.get(em), match_on: "email" };
          else {
            const byPhone = n.phone_norm ? exLeads.filter((l) => l.phone_norm === n.phone_norm) : [];
            const byEmail = em ? exLeads.filter((l) => l.email_norm === em) : [];
            const cPhone = n.phone_norm ? exContacts.filter((c) => c.phone_norm === n.phone_norm) : [];
            const cEmail = em ? exContacts.filter((c) => c.email_norm === em) : [];
            if (byPhone.length || byEmail.length) dup = { type: "lead", ids: [...new Set([...byPhone, ...byEmail].map((x) => x.id))], match_on: byPhone.length ? "phone" : "email", shared_contact: byPhone.length > 1 || cPhone.some((c) => c.phone_shared) };
            else if (cPhone.length || cEmail.length) dup = { type: "contact", ids: [...new Set([...cPhone, ...cEmail].map((x) => x.id))], match_on: cPhone.length ? "phone" : "email", shared_contact: cPhone.some((c) => c.phone_shared) };
          }
        }
        if (!p.errors.length) {
          if (n.phone_norm && !seenPhone.has(n.phone_norm)) seenPhone.set(n.phone_norm, p.rowNo);
          if (n.email_norm && !seenEmail.has(n.email_norm.toLowerCase())) seenEmail.set(n.email_norm.toLowerCase(), p.rowNo);
        }
        const status = p.errors.length ? "error" : dup ? "duplicate" : "valid";
        return { ...p, dup, status, decision: status === "valid" ? "include" : "skip" };
      });
      const prior = (await ctx.q<any>("SELECT id, file_name, status, created_at FROM import_batches WHERE content_hash = $1 AND status IN ('previewed','committed') ORDER BY created_at DESC LIMIT 1", [hash]))[0];
      const id = newId("imp");
      const counts = { total: rows.length, valid: rows.filter((r) => r.status === "valid").length, error: rows.filter((r) => r.status === "error").length, duplicate: rows.filter((r) => r.status === "duplicate").length };
      await ctx.tx(async (q) => {
        await q.query("INSERT INTO import_batches (id, tenant_id, file_name, mime, size_bytes, content_hash, status, reject_reason, mapping, defaults, total_rows, valid_rows, error_rows, duplicate_rows, committed_rows, created_by, created_at, version) VALUES ($1,$2,$3,$4,$5,$6,'previewed',NULL,$7,$8,$9,$10,$11,$12,0,$13,$14,1)",
          [id, ctx.tenant.id, b.file_name, b.mime || null, size, hash, JSON.stringify(mapping), JSON.stringify(defaults), counts.total, counts.valid, counts.error, counts.duplicate, ctx.member.id, a.now]);
        for (let i = 0; i < rows.length; i += 200) {
          const chunk = rows.slice(i, i + 200);
          const params: unknown[] = [];
          const values = chunk.map((r) => {
            params.push(newId("imr"), ctx.tenant.id, id, r.rowNo, JSON.stringify(r.data), JSON.stringify(r.normalized), r.status, JSON.stringify(r.errors), r.dup ? JSON.stringify(r.dup) : null, r.decision);
            const o = params.length - 10;
            return `($${o + 1},$${o + 2},$${o + 3},$${o + 4},$${o + 5},$${o + 6},$${o + 7},$${o + 8},$${o + 9},$${o + 10})`;
          });
          await q.query(`INSERT INTO import_rows (id, tenant_id, batch_id, row_no, data, normalized, status, errors, duplicate_of, decision) VALUES ${values.join(",")}`, params);
        }
        await ctx.audit(q, { action: "import.preview", object_type: "import_batch", object_id: id, summary: `Xem trước tệp ${b.file_name}: ${counts.total} dòng, ${counts.valid} hợp lệ, ${counts.duplicate} nghi trùng, ${counts.error} lỗi` });
      });
      ctx.emit({ to: [ctx.member.id], type: "import.updated", data: { id } });
      const warnings = prior ? [`Tệp có cùng nội dung với batch ${prior.id} (${prior.file_name}, trạng thái ${prior.status}). Kiểm tra để tránh nhập lặp.`] : [];
      return { status: 201, body: { data: { id, status: "previewed", counts, mapping, headers, warnings }, meta: ctx.meta({ warnings }) } };
    }, { required: true })
  );

  app.get("/api/v1/imports/:id", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = z.object({ id: zId }).parse(req.params);
    const f = z.object({ status: z.enum(["valid", "error", "duplicate", "committed", "skipped"]).optional(), cursor: z.string().max(400).optional(), limit: z.coerce.number().int().min(1).max(500).optional() }).parse(req.query ?? {});
    const b = await loadBatch(ctx, id);
    const rows = await ctx.q<any>(`SELECT * FROM import_rows WHERE batch_id = $1 ${f.status ? "AND status = $2" : ""} ORDER BY row_no`, f.status ? [id, f.status] : [id]);
    const pg = pageOf(rows, f.cursor, f.limit ?? 200, `imp:${id}:${f.status ?? ""}`, 500);
    const dups = await resolveDuplicates(ctx, pg.items);
    const leadIds = pg.items.map((r) => r.lead_id).filter(Boolean);
    const lp: unknown[] = [leadIds];
    const leadCodes = new Map<string, string>(leadIds.length ? (await ctx.q<any>(`SELECT l.id, l.code FROM leads l WHERE l.id = ANY($1) AND ${leadVisibilitySql(ctx, "l", lp)}`, lp)).map((x) => [x.id, x.code]) : []);
    const members = await membersLite(ctx, [b.created_by, b.committed_by]);
    const included = (await ctx.q<any>("SELECT count(*)::int AS n FROM import_rows WHERE batch_id = $1 AND decision = 'include' AND status IN ('valid','duplicate') AND lead_id IS NULL", [id]))[0]?.n ?? 0;
    return sendOk(reply, { batch: { ...batchDto(b, members), to_commit: Number(included) }, rows: pg.items.map((r) => rowDto(r, dups, leadCodes)), fields: IMPORT_FIELDS.map((k) => ({ key: k, label: IMPORT_FIELD_LABELS[k] })) }, ctx.meta({ as_of: ctx.nowIso(), version: b.version }), { page: pg.page });
  });

  /** Người duyệt chọn dòng nghi trùng "vẫn tạo mới" hoặc bỏ qua dòng hợp lệ; dòng lỗi không thể đưa vào. */
  app.patch("/api/v1/imports/:id/rows", async (req, reply) =>
    withIdempotency(req, reply, "PATCH /imports/:id/rows", async () => {
      const ctx = req.ctx;
      const { id } = z.object({ id: zId }).parse(req.params);
      const body = z.strictObject({ expected_version: zVersion, decisions: z.array(z.strictObject({ row_no: z.number().int().min(1), decision: z.enum(["include", "skip"]) })).min(1).max(5000) }).parse(req.body ?? {});
      const b = await loadBatch(ctx, id);
      if (b.status !== "previewed") throw new DomainError("CONFLICT", "Batch đã ghi hoặc đã huỷ; không đổi quyết định được");
      assertVersion(b.version, body.expected_version, "Batch nhập");
      const rows = await ctx.q<any>("SELECT row_no, status FROM import_rows WHERE batch_id = $1 AND row_no = ANY($2)", [id, body.decisions.map((d) => d.row_no)]);
      const byNo = new Map(rows.map((r) => [r.row_no, r]));
      const fe: Record<string, string> = {};
      for (const d of body.decisions) {
        const r = byNo.get(d.row_no);
        if (!r) fe[`row_${d.row_no}`] = "Không có dòng này";
        else if (d.decision === "include" && r.status === "error") fe[`row_${d.row_no}`] = "Dòng lỗi không thể nhập; sửa tệp rồi kiểm tra lại";
      }
      if (Object.keys(fe).length) throw new DomainError("VALIDATION_FAILED", "Có quyết định không hợp lệ", { fieldErrors: fe });
      const v = await ctx.tx(async (q) => {
        const up = await q.query<{ version: number }>("UPDATE import_batches SET version = version + 1 WHERE id = $1 AND version = $2 AND status = 'previewed' RETURNING version", [id, body.expected_version]);
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Batch vừa thay đổi");
        for (const d of body.decisions) await q.query("UPDATE import_rows SET decision = $3 WHERE batch_id = $1 AND row_no = $2 AND status <> 'error' AND lead_id IS NULL", [id, d.row_no, d.decision]);
        return up.rows[0].version;
      });
      ctx.emit({ to: [ctx.member.id], type: "import.updated", data: { id } });
      return { status: 200, body: { data: { id, version: v }, meta: ctx.meta({ version: v }) } };
    }, { required: true })
  );

  /** Ghi chỉ dòng được duyệt. Chạy lại không nhân đôi: batch đã ghi trả kết quả cũ; khoá nguồn chặn tạo trùng lead. */
  app.post("/api/v1/imports/:id/commit", async (req, reply) =>
    withIdempotency(req, reply, "POST /imports/:id/commit", async () => {
      const ctx = req.ctx;
      const { id } = z.object({ id: zId }).parse(req.params);
      const body = z.strictObject({ expected_version: zVersion.optional() }).parse(req.body ?? {});
      const b = await loadBatch(ctx, id);
      const summary = async (already: boolean) => {
        const cur = (await ctx.q<any>("SELECT * FROM import_batches WHERE id = $1", [id]))[0];
        const created = (await ctx.q<any>("SELECT count(*)::int AS n FROM import_rows WHERE batch_id = $1 AND lead_id IS NOT NULL", [id]))[0]?.n ?? 0;
        return { status: 200, body: { data: { id, status: cur.status, committed_rows: cur.committed_rows, leads_created: Number(created), already_committed: already, version: cur.version }, meta: ctx.meta() } };
      };
      if (b.status === "committed") return summary(true);
      if (b.status !== "previewed") throw new DomainError("CONFLICT", b.status === "rejected" ? "Batch bị chặn, không ghi được" : "Batch đã huỷ");
      if (body.expected_version !== undefined) assertVersion(b.version, body.expected_version, "Batch nhập");
      const a = actorOfCtx(ctx);
      let res: { created: number; owners: string[] };
      try {
        res = await ctx.tx(async (q) => {
          const lock = await q.query<{ version: number }>("UPDATE import_batches SET status = 'committed', committed_by = $3, committed_at = $4, version = version + 1 WHERE id = $1 AND version = $2 AND status = 'previewed' RETURNING version", [id, b.version, ctx.member.id, a.now]);
          if (!lock.rows.length) throw new DomainError("VERSION_CONFLICT", "Batch vừa thay đổi hoặc đang được ghi");
          const { rs } = await activeRuleSet(q);
          const rows = (await q.query<any>("SELECT * FROM import_rows WHERE batch_id = $1 AND decision = 'include' AND status IN ('valid','duplicate') AND lead_id IS NULL ORDER BY row_no", [id])).rows;
          let created = 0;
          const owners: string[] = [];
          for (const r of rows) {
            const out = await createImportedLead(q, a, ctx, b, r, rs);
            await q.query("UPDATE import_rows SET status = 'committed', lead_id = $3 WHERE batch_id = $1 AND row_no = $2", [id, r.row_no, out.id]);
            if (out.created) created++;
            if (out.owner_id) owners.push(out.owner_id);
          }
          await q.query("UPDATE import_rows SET status = 'skipped' WHERE batch_id = $1 AND decision = 'skip' AND status IN ('valid','duplicate') AND lead_id IS NULL", [id]);
          const n = (await q.query<any>("SELECT count(*)::int AS n FROM import_rows WHERE batch_id = $1 AND lead_id IS NOT NULL", [id])).rows[0]?.n ?? 0;
          await q.query("UPDATE import_batches SET committed_rows = $2 WHERE id = $1", [id, n]);
          await ctx.audit(q, { action: "import.commit", object_type: "import_batch", object_id: id, summary: `Ghi batch ${b.file_name}: ${created} lead mới` });
          return { created, owners };
        });
      } catch (e) {
        const cur = (await ctx.q<any>("SELECT status FROM import_batches WHERE id = $1", [id]))[0];
        if (cur?.status === "committed") return summary(true);
        throw e;
      }
      ctx.emit({ to: [ctx.member.id], type: "import.updated", data: { id } });
      if (res.owners.length) {
        ctx.emit({ to: [...new Set(res.owners)], type: "lead.assigned", data: { import_batch_id: id } });
        ctx.emit({ to: [...new Set(res.owners)], type: "badge.changed", data: {} });
      }
      return summary(false);
    }, { required: true })
  );

  app.post("/api/v1/imports/:id/cancel", async (req, reply) =>
    withIdempotency(req, reply, "POST /imports/:id/cancel", async () => {
      const ctx = req.ctx;
      const { id } = z.object({ id: zId }).parse(req.params);
      const body = z.strictObject({ expected_version: zVersion }).parse(req.body ?? {});
      const b = await loadBatch(ctx, id);
      if (b.status !== "previewed") throw new DomainError("CONFLICT", "Chỉ huỷ batch chưa ghi");
      assertVersion(b.version, body.expected_version, "Batch nhập");
      await ctx.tx(async (q) => {
        const up = await q.query("UPDATE import_batches SET status = 'cancelled', version = version + 1 WHERE id = $1 AND version = $2 AND status = 'previewed' RETURNING id", [id, body.expected_version]);
        if (!up.rows.length) throw new DomainError("VERSION_CONFLICT", "Batch vừa thay đổi");
        await ctx.audit(q, { action: "import.cancel", object_type: "import_batch", object_id: id, summary: `Huỷ batch ${b.file_name}` });
      });
      ctx.emit({ to: [ctx.member.id], type: "import.updated", data: { id } });
      return { status: 200, body: { data: { id, status: "cancelled" }, meta: ctx.meta() } };
    }, { required: true })
  );

  /** Báo cáo dòng lỗi/nghi trùng: CSV qua toCsv (ô bắt đầu bằng =, +, -, @ được vô hiệu hoá), có BOM cho Excel. */
  app.get("/api/v1/imports/:id/errors.csv", async (req, reply) => {
    const ctx = req.ctx;
    const { id } = z.object({ id: zId }).parse(req.params);
    const b = await loadBatch(ctx, id);
    const rows = await ctx.q<any>("SELECT * FROM import_rows WHERE batch_id = $1 AND (status IN ('error','duplicate','skipped')) ORDER BY row_no", [id]);
    const dups = await resolveDuplicates(ctx, rows);
    const headers = Object.keys(b.mapping ?? {});
    const out = rows.map((r) => ({
      dong: r.row_no,
      ket_qua: r.status === "error" ? "Lỗi dữ liệu" : r.status === "duplicate" ? "Nghi trùng" : "Bỏ qua",
      ly_do: r.status === "error" ? (r.errors ?? []).map((e: any) => e.message).join("; ") : dups.get(r.row_no)?.label ?? "Người duyệt chọn bỏ qua",
      ...Object.fromEntries(headers.map((h, i) => [`c${i}`, r.data?.[h] ?? ""]))
    }));
    const csv = "﻿" + toCsv(out, ["dong", "ket_qua", "ly_do", ...headers.map((_, i) => `c${i}`)], ["Dòng", "Kết quả", "Lý do", ...headers]);
    await ctx.tx((q) => ctx.audit(q, { action: "import.error_report", object_type: "import_batch", object_id: id, summary: `Tải báo cáo lỗi batch ${b.file_name} (${rows.length} dòng)` }));
    const safeName = b.file_name.replace(/\.csv$/i, "").replace(/[^\w.-]+/g, "_").slice(0, 80);
    return reply.status(200).header("content-type", "text/csv; charset=utf-8").header("content-disposition", `attachment; filename="bao_cao_loi_${safeName}.csv"`).send(csv);
  });
}
