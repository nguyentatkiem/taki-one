/**
 * Fixtures của nhóm G2 (Khách hàng 360, doanh nghiệp, phân khúc, tái mua). Chỉ nhóm G2 sửa file này.
 * Toàn bộ là dữ liệu mô phỏng: tên, số điện thoại, email, quyền lợi và sự cố hỗ trợ đều giả lập.
 * - customer_entitlements: quyền lợi đang có của khách thắng (bắt buộc ent_minhchau_community hết hạn 10/12/2026) + quyền lợi cũ trước CRM.
 * - support_cases: sự cố mở của Hoàng Yến chặn bán thêm theo chính sách CSKH.
 * - customer_segments + segment_members: phân khúc động "Chủ doanh nghiệp Hà Nội quan tâm AI", tĩnh "Khách hội thảo 21/11"...
 *   (phân khúc động tính sẵn ở finalize từ dữ liệu cuối cùng; máy chủ tính lại theo lịch).
 * - 12 khách hàng/liên hệ phụ KH-015..KH-026 (hai người dùng chung điện thoại gia đình, một người thuộc hai doanh nghiệp).
 */
import { fold, normalizeEmail, normalizePhone } from "@taki/domain";
import { vn, type Row } from "../util";
import { CUS, M, OPP, PRD, T, TEAM } from "../ids";
import { PRODUCTS } from "../world";

const AI_PRODUCTS = [PRD.aiOwner, PRD.coachingAi, PRD.aiAgent, PRD.workshop];
const TODAY = "2026-11-23";

interface ExtraContact { id: string; name: string; email?: string; phone?: string; title?: string; role?: string; primary?: boolean; shared?: boolean }
interface ExtraCustomer {
  id: string; code: string; kind: "person" | "organization"; name: string; owner: string; team: string; lifecycle: "prospect" | "customer" | "former"; region: string; created: string; tags?: string[];
  account?: { id: string; legal: string; short: string; industry: string; size: string; tax?: string; website?: string; address: string };
  contacts: ExtraContact[];
}

/** Khách hàng phụ (mã KH-015 trở đi, không trùng KH-001..014 của xương sống). */
export const G2_CUSTOMERS: ExtraCustomer[] = [
  { id: "cus_g2_long", code: "KH-015", kind: "person", name: "Đỗ Văn Long", owner: "thao", team: TEAM.b2c, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-21", tags: ["Hội thảo 21/11"],
    contacts: [{ id: "con_g2_long", name: "Đỗ Văn Long", email: "dovanlong@mail.example", phone: "0987 000 915", primary: true, shared: true }] },
  { id: "cus_g2_hang", code: "KH-016", kind: "person", name: "Đỗ Thị Hằng", owner: "duc", team: TEAM.b2c, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-22",
    contacts: [{ id: "con_g2_hang", name: "Đỗ Thị Hằng", email: "dothihang@mail.example", phone: "0987 000 915", primary: true, shared: true }] },
  { id: "cus_g2_phuthinh", code: "KH-017", kind: "organization", name: "Công ty Phú Thịnh", owner: "tuan", team: TEAM.b2b, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-21", tags: ["Hội thảo 21/11", "Dược phẩm"],
    account: { id: "acc_g2_phuthinh", legal: "Công ty CP Dược Phú Thịnh (mô phỏng)", short: "Phú Thịnh", industry: "Phân phối dược phẩm", size: "50-200", tax: "0109999017", address: "Hai Bà Trưng, Hà Nội" },
    contacts: [
      { id: "con_g2_tam", name: "Bùi Thanh Tâm", email: "tam.bui@phuthinh.example", phone: "0977 000 917", title: "Giám đốc vận hành", role: "decision_maker", primary: true },
      { id: "con_g2_quyen", name: "Lại Thu Quyên", email: "ketoan@phuthinh.example", title: "Kế toán trưởng", role: "accountant" }
    ] },
  { id: "cus_g2_tanviet", code: "KH-018", kind: "organization", name: "Công ty Tân Việt", owner: "tuan", team: TEAM.b2b, lifecycle: "prospect", region: "Hà Nội", created: "2026-10-01", tags: ["Công nghệ"],
    account: { id: "acc_g2_tanviet", legal: "Công ty TNHH Công nghệ Tân Việt (mô phỏng)", short: "Tân Việt", industry: "Phần mềm", size: "10-50", website: "tanviet.example", address: "Cầu Giấy, Hà Nội" },
    contacts: [{ id: "con_g2_viet", name: "Trịnh Quốc Việt", email: "viet.trinh@tanviet.example", phone: "0977 000 918", title: "Giám đốc", role: "decision_maker", primary: true }] },
  { id: "cus_g2_dailoc", code: "KH-019", kind: "organization", name: "Công ty Đại Lộc", owner: "minhanh", team: TEAM.b2b, lifecycle: "customer", region: "TP.HCM", created: "2026-05-20", tags: ["Bán lẻ"],
    account: { id: "acc_g2_dailoc", legal: "Công ty TNHH Thương mại Đại Lộc (mô phỏng)", short: "Đại Lộc", industry: "Bán lẻ điện máy", size: "200+", address: "Quận 1, TP.HCM" },
    contacts: [{ id: "con_g2_loc", name: "Hà Văn Lộc", email: "loc.ha@dailoc.example", phone: "0977 000 919", title: "Giám đốc", role: "decision_maker", primary: true }] },
  { id: "cus_g2_thuytien", code: "KH-020", kind: "person", name: "Lâm Thuỷ Tiên", owner: "lan", team: TEAM.b2c, lifecycle: "customer", region: "Hà Nội", created: "2025-12-15", tags: ["Thành viên cộng đồng"],
    contacts: [{ id: "con_g2_thuytien", name: "Lâm Thuỷ Tiên", email: "thuytien@mail.example", phone: "0978 000 920", primary: true }] },
  { id: "cus_g2_baongoc", code: "KH-021", kind: "person", name: "Trần Bảo Ngọc", owner: "thao", team: TEAM.b2c, lifecycle: "customer", region: "TP.HCM", created: "2026-08-01",
    contacts: [{ id: "con_g2_baongoc", name: "Trần Bảo Ngọc", email: "baongoc@mail.example", phone: "0978 000 921", primary: true }] },
  { id: "cus_g2_kimlong", code: "KH-022", kind: "organization", name: "Công ty Kim Long", owner: "hung", team: TEAM.b2b, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-21", tags: ["Hội thảo 21/11", "Sản xuất"],
    account: { id: "acc_g2_kimlong", legal: "Công ty CP Cơ khí Kim Long (mô phỏng)", short: "Kim Long", industry: "Cơ khí chế tạo", size: "200+", address: "Gia Lâm, Hà Nội" },
    contacts: [{ id: "con_g2_kim", name: "Kim Văn Toàn", email: "toan.kim@kimlong.example", phone: "0977 000 922", title: "Tổng giám đốc", role: "decision_maker", primary: true }] },
  { id: "cus_g2_huongsen", code: "KH-023", kind: "person", name: "Phạm Hương Sen", owner: "duc", team: TEAM.b2c, lifecycle: "prospect", region: "Đà Nẵng", created: "2026-11-17",
    contacts: [{ id: "con_g2_huongsen", name: "Phạm Hương Sen", email: "huongsen@mail.example", phone: "0978 000 923", primary: true }] },
  { id: "cus_g2_namviet", code: "KH-024", kind: "organization", name: "Công ty Nam Việt Logistics", owner: "minhanh", team: TEAM.b2b, lifecycle: "former", region: "TP.HCM", created: "2025-03-10", tags: ["Logistics"],
    account: { id: "acc_g2_namviet", legal: "Công ty TNHH Nam Việt Logistics (mô phỏng)", short: "Nam Việt", industry: "Logistics", size: "50-200", address: "Thủ Đức, TP.HCM" },
    contacts: [{ id: "con_g2_nam", name: "Ông Văn Nam", email: "nam.ong@namviet.example", phone: "0977 000 924", title: "Trưởng phòng Nhân sự", role: "influencer", primary: true }] },
  { id: "cus_g2_minhkhoa", code: "KH-025", kind: "person", name: "Đinh Minh Khoa", owner: "thao", team: TEAM.b2c, lifecycle: "prospect", region: "Hà Nội", created: "2026-11-21", tags: ["Hội thảo 21/11"],
    contacts: [{ id: "con_g2_minhkhoa", name: "Đinh Minh Khoa", email: "minhkhoa@mail.example", phone: "0978 000 925", primary: true }] },
  { id: "cus_g2_sonca", code: "KH-026", kind: "organization", name: "Công ty Sơn Ca Media", owner: "tuan", team: TEAM.b2b, lifecycle: "prospect", region: "Đà Nẵng", created: "2026-11-10", tags: ["Truyền thông"],
    account: { id: "acc_g2_sonca", legal: "Công ty TNHH Sơn Ca Media (mô phỏng)", short: "Sơn Ca Media", industry: "Truyền thông", size: "10-50", address: "Hải Châu, Đà Nẵng" },
    contacts: [{ id: "con_g2_sonca", name: "Vũ Sơn Ca", email: "sonca.vu@sonca.example", phone: "0977 000 926", title: "Giám đốc sáng tạo", role: "decision_maker", primary: true }] }
];

function product(id: string) {
  return PRODUCTS.find((p) => p.id === id)!;
}

export function tables(_world: Record<string, Row[]>): Record<string, Row[]> {
  const customers: Row[] = [];
  const contacts: Row[] = [];
  const accounts: Row[] = [];
  const account_contacts: Row[] = [];
  for (const c of G2_CUSTOMERS) {
    const at = vn(c.created, "10:00");
    const primary = c.contacts.find((x) => x.primary) ?? c.contacts[0];
    const contactText = c.contacts.map((x) => `${x.name} ${x.email ?? ""} ${normalizePhone(x.phone).e164 ?? ""}`).join(" ");
    customers.push({
      id: c.id, tenant_id: T, code: c.code, kind: c.kind, display_name: c.name, contact_id: c.kind === "person" ? primary.id : null, account_id: c.account?.id ?? null, owner_id: M(c.owner), team_id: c.team,
      lifecycle: c.lifecycle, segment: c.kind === "organization" ? "B2B" : "B2C", region: c.region, tags: c.tags ?? [], source_lead_id: null, merged_into_id: null, is_test: false,
      search_text: fold(`${c.code} ${c.name} ${c.account?.legal ?? ""} ${c.account?.tax ?? ""} ${contactText}`), created_by: M(c.owner), created_at: at, updated_at: at, version: 1
    });
    if (c.account) {
      accounts.push({ id: c.account.id, tenant_id: T, customer_id: c.id, legal_name: c.account.legal, short_name: c.account.short, tax_code: c.account.tax ?? null, industry: c.account.industry, size_band: c.account.size, website: c.account.website ?? null, address: c.account.address, parent_account_id: null, search_text: fold(`${c.account.legal} ${c.account.short} ${c.account.tax ?? ""}`), created_by: M(c.owner), created_at: at, updated_at: at, version: 1 });
    }
    for (const p of c.contacts) {
      const ph = normalizePhone(p.phone);
      const em = normalizeEmail(p.email);
      contacts.push({ id: p.id, tenant_id: T, customer_id: c.kind === "person" ? c.id : null, display_name: p.name, email: p.email ?? null, email_norm: em.normalized, phone: ph.e164 ? p.phone : null, phone_norm: ph.e164, phone_raw: p.phone ?? null, phone_shared: Boolean(p.shared), verified_at: at, title: p.title ?? null, city: c.region, search_text: fold(`${p.name} ${p.email ?? ""} ${ph.e164 ?? ""} ${p.title ?? ""}`), merged_into_id: null, created_by: M(c.owner), created_at: at, updated_at: at, version: 1 });
      if (c.account) account_contacts.push({ id: `ac_${p.id}`, tenant_id: T, account_id: c.account.id, contact_id: p.id, role: p.role ?? "other", is_primary: Boolean(p.primary), valid_from: c.created, valid_to: null, note: null, created_by: M(c.owner), created_at: at, version: 1 });
    }
  }
  // Một danh tính, nhiều quan hệ: Bùi Thanh Tâm (Phú Thịnh) đồng thời là cố vấn vận hành của Tân Việt trong thời hạn hợp đồng (không nhân bản người)
  account_contacts.push({ id: "ac_g2_tam_tanviet", tenant_id: T, account_id: "acc_g2_tanviet", contact_id: "con_g2_tam", role: "influencer", is_primary: false, valid_from: "2026-10-01", valid_to: "2027-03-31", note: "Cố vấn vận hành theo hợp đồng bán thời gian (mô phỏng)", created_by: M("tuan"), created_at: vn("2026-10-01", "10:00"), version: 1 });
  // Tân Việt cũng ghi Tâm vào tìm kiếm của khách (tìm theo tên người liên hệ ra cả hai doanh nghiệp)
  const tv = customers.find((x) => x.id === "cus_g2_tanviet")!;
  tv.search_text = fold(`${tv.search_text} Bùi Thanh Tâm tam.bui@phuthinh.example +84977000917`);

  const c = (id: string, customer: string, contact: string, channel: string, purpose: string, status: string, at: string, source = "Form đăng ký sự kiện (văn bản đồng ý v2)", revoked?: string) => ({ id, tenant_id: T, customer_id: customer, contact_id: contact, lead_id: null, channel, purpose, status, source, text_version: "consent-v2", recorded_at: at, recorded_by: null, revoked_at: revoked ?? null, superseded_at: null, note: null });
  const consents: Row[] = [
    c("cst_g2_long_email_mkt", "cus_g2_long", "con_g2_long", "email", "marketing", "granted", vn("2026-11-21", "15:00")),
    c("cst_g2_long_phone_care", "cus_g2_long", "con_g2_long", "phone", "care", "granted", vn("2026-11-21", "15:00")),
    c("cst_g2_hang_phone_care", "cus_g2_hang", "con_g2_hang", "phone", "care", "granted", vn("2026-11-22", "10:00"), "Xác nhận qua điện thoại với sales"),
    c("cst_g2_tam_email_care", "cus_g2_phuthinh", "con_g2_tam", "email", "care", "granted", vn("2026-11-21", "15:20")),
    c("cst_g2_tam_email_mkt", "cus_g2_phuthinh", "con_g2_tam", "email", "marketing", "granted", vn("2026-11-21", "15:20")),
    c("cst_g2_thuytien_email_mkt", "cus_g2_thuytien", "con_g2_thuytien", "email", "marketing", "granted", vn("2025-12-15"), "Form gia hạn cộng đồng (văn bản đồng ý v2)"),
    c("cst_g2_thuytien_phone_care", "cus_g2_thuytien", "con_g2_thuytien", "phone", "care", "granted", vn("2025-12-15"), "Form gia hạn cộng đồng (văn bản đồng ý v2)"),
    c("cst_g2_baongoc_email_mkt", "cus_g2_baongoc", "con_g2_baongoc", "email", "marketing", "denied", vn("2026-11-06", "09:00"), "Khách trả lời email từ chối nhận tin"),
    c("cst_g2_baongoc_phone_care", "cus_g2_baongoc", "con_g2_baongoc", "phone", "care", "granted", vn("2026-08-01")),
    c("cst_g2_minhkhoa_email_mkt", "cus_g2_minhkhoa", "con_g2_minhkhoa", "email", "marketing", "granted", vn("2026-11-21", "15:30")),
    c("cst_g2_kim_email_mkt", "cus_g2_kimlong", "con_g2_kim", "email", "marketing", "unknown", vn("2026-11-21", "15:40")),
    c("cst_g2_loc_phone_care", "cus_g2_dailoc", "con_g2_loc", "phone", "care", "granted", vn("2026-05-20")),
    c("cst_g2_loc_email_mkt", "cus_g2_dailoc", "con_g2_loc", "email", "marketing", "granted", vn("2026-05-20"))
  ];
  const suppressions: Row[] = [
    { id: "sup_g2_baongoc_email_mkt", tenant_id: T, customer_id: "cus_g2_baongoc", contact_id: "con_g2_baongoc", lead_id: null, channel: "email", purpose: "marketing", reason: "Khách từ chối nhận tin tiếp thị qua email (06/11/2026)", created_by: M("thao"), created_at: vn("2026-11-06", "09:00"), lifted_at: null, lifted_by: null }
  ];

  // Quyền lợi (đọc từ LMS/vận hành): bắt buộc ent_minhchau_community hết hạn 10/12/2026 để tái mua (M25)
  const ent = (id: string, customer: string, prd: string, opp: string | null, starts: string, ends: string | null, status: string, source: string, benefits?: string[]) => ({ id, tenant_id: T, customer_id: customer, product_id: prd, opportunity_id: opp, starts_on: starts, ends_on: ends, benefits: benefits ?? [...product(prd).benefits], status, source_system: source, created_at: vn(starts, "08:00") });
  const customer_entitlements: Row[] = [
    ent("ent_minhchau_community", CUS.minhChau, PRD.community, OPP.o190, "2025-12-10", "2026-12-10", "active", "lms"),
    ent("ent_g2_haidang_coaching", CUS.haiDang, PRD.coachingAi, OPP.o101, "2026-11-12", "2027-02-12", "active", "ops"),
    ent("ent_g2_thanhcong_workshop", CUS.thanhCong, PRD.workshop, OPP.o103, "2026-11-25", "2026-12-25", "active", "ops", ["1 ngày tại doanh nghiệp", "Hỗ trợ hỏi đáp 30 ngày sau workshop"]),
    ent("ent_g2_hoangyen_aiowner", CUS.hoangYen, PRD.aiOwner, OPP.o201, "2026-11-10", "2027-02-10", "active", "lms"),
    ent("ent_g2_dailoc_coaching", "cus_g2_dailoc", PRD.coachingAi, null, "2026-06-05", "2026-12-05", "active", "ops"),
    ent("ent_g2_thuytien_community", "cus_g2_thuytien", PRD.community, null, "2025-12-18", "2026-12-18", "active", "lms"),
    ent("ent_g2_baongoc_aiowner", "cus_g2_baongoc", PRD.aiOwner, null, "2026-08-05", "2026-11-05", "expired", "lms")
  ];

  // Yêu cầu hỗ trợ đọc từ hệ thống CSKH (mô phỏng). Sự cố mở của Hoàng Yến chặn bán thêm theo chính sách.
  const support_cases: Row[] = [
    { id: "sc_g2_hoangyen_group", tenant_id: T, customer_id: CUS.hoangYen, code: "HT-001", subject: "Chưa vào được nhóm hỏi đáp của khoá học", severity: "medium", status: "open", blocks_upsell: true, opened_at: vn("2026-11-20", "09:10"), resolved_at: null, source_system: "cskh" },
    { id: "sc_g2_haidang_schedule", tenant_id: T, customer_id: CUS.haiDang, code: "HT-002", subject: "Đổi lịch buổi coaching số 2", severity: "low", status: "resolved", blocks_upsell: false, opened_at: vn("2026-11-17", "14:00"), resolved_at: vn("2026-11-19", "10:00"), source_system: "cskh" },
    { id: "sc_g2_thuytien_docs", tenant_id: T, customer_id: "cus_g2_thuytien", code: "HT-003", subject: "Chưa nhận tài liệu thành viên tháng 11", severity: "low", status: "pending", blocks_upsell: false, opened_at: vn("2026-11-21", "16:00"), resolved_at: null, source_system: "cskh" }
  ];

  const segAt = vn("2026-11-21", "17:00");
  const customer_segments: Row[] = [
    { id: "seg_g2_hn_ai", tenant_id: T, name: "Chủ doanh nghiệp Hà Nội quan tâm AI", description: "Khách ở Hà Nội có cơ hội quan tâm sản phẩm AI (khoá học, coaching, AI Agent, workshop)", kind: "dynamic", definition: { op: "and", conditions: [{ field: "region", op: "eq", value: "Hà Nội" }, { field: "product_interest", op: "in", value: AI_PRODUCTS }] }, visibility: "tenant", owner_id: M("trung"), team_id: TEAM.bgd, refresh_schedule: "daily", match_count: null, last_computed_at: null, created_at: segAt, updated_at: segAt, version: 1 },
    { id: "seg_g2_event_2111", tenant_id: T, name: "Khách hội thảo 21/11", description: "Danh sách tĩnh khách tham dự Hội thảo AI cho doanh nghiệp 21/11 (mô phỏng)", kind: "static", definition: { op: "and", conditions: [] }, visibility: "tenant", owner_id: M("trung"), team_id: TEAM.bgd, refresh_schedule: null, match_count: null, last_computed_at: segAt, created_at: segAt, updated_at: segAt, version: 1 },
    { id: "seg_g2_b2c_renewal", tenant_id: T, name: "Khách cá nhân có quyền lợi hết hạn trong 60 ngày", description: "Nguồn cho chăm sóc gia hạn khoá học và cộng đồng", kind: "dynamic", definition: { op: "and", conditions: [{ field: "kind", op: "eq", value: "person" }, { field: "entitlement_ends_within_days", op: "lte", value: 60 }] }, visibility: "team", owner_id: M("hoa"), team_id: TEAM.b2c, refresh_schedule: "daily", match_count: null, last_computed_at: null, created_at: segAt, updated_at: segAt, version: 1 },
    { id: "seg_g2_b2b_priority", tenant_id: T, name: "Khách B2B ưu tiên quý 4", description: "Danh sách riêng của trưởng nhóm B2B", kind: "static", definition: { op: "and", conditions: [] }, visibility: "private", owner_id: M("hung"), team_id: TEAM.b2b, refresh_schedule: null, match_count: null, last_computed_at: segAt, created_at: segAt, updated_at: segAt, version: 1 }
  ];
  const member = (seg: string, cus: string, by: string) => ({ tenant_id: T, segment_id: seg, customer_id: cus, added_at: segAt, added_by: by });
  const segment_members: Row[] = [
    ...[CUS.binhMinh, "cus_g2_long", "cus_g2_phuthinh", "cus_g2_kimlong", "cus_g2_minhkhoa"].map((id) => member("seg_g2_event_2111", id, M("trung"))),
    ...[CUS.minhAn, CUS.anPhat, CUS.vietLong, "cus_g2_kimlong"].map((id) => member("seg_g2_b2b_priority", id, M("hung")))
  ];

  const duplicate_candidates: Row[] = [
    { id: "dup_g2_long_hang", tenant_id: T, object_type: "customer", a_id: "cus_g2_long", b_id: "cus_g2_hang", match_on: "phone", confidence: "low", shared_contact: true, status: "open", note: "Cùng số điện thoại gia đình, khác tên và email: chỉ gợi ý, không tự hợp nhất", created_at: vn("2026-11-22", "10:00"), resolved_by: null, resolved_at: null }
  ];

  const data_requests: Row[] = [
    { id: "dr_g2_chau_export", tenant_id: T, customer_id: CUS.minhChau, kind: "export", status: "open", identity_verified: false, owner_id: M("trung"), requested_via: "Email khách gửi bộ phận CSKH", note: "Khách yêu cầu bản sao dữ liệu cá nhân đang lưu (mô phỏng)", created_by: M("thao"), created_at: vn("2026-11-20", "11:00"), due_at: vn("2026-12-04", "17:00"), closed_at: null, version: 1 }
  ];

  return { customers, contacts, accounts, account_contacts, consents, suppressions, customer_entitlements, support_cases, customer_segments, segment_members, duplicate_candidates, data_requests };
}

/** Tính sẵn phân khúc động từ dữ liệu cuối cùng (mọi nhóm) để màn M11 có số ngay khi khởi động; máy chủ tính lại theo lịch. */
export function finalize(all: Record<string, Row[]>): void {
  const segs = (all.customer_segments ?? []).filter((s) => String(s.id).startsWith("seg_g2_"));
  const customers = (all.customers ?? []).filter((c) => c.tenant_id === T && !c.merged_into_id && !c.is_test);
  const opps = (all.opportunities ?? []).filter((o) => o.tenant_id === T);
  const ents = (all.customer_entitlements ?? []).filter((e) => e.tenant_id === T);
  const members = (all.segment_members ??= []);
  const plus60 = new Date(Date.parse(`${TODAY}T00:00:00Z`) + 60 * 86_400_000).toISOString().slice(0, 10);
  for (const s of segs) {
    let ids: string[];
    if (s.kind === "dynamic" && s.id === "seg_g2_hn_ai") {
      ids = customers.filter((c) => c.region === "Hà Nội" && opps.some((o) => o.customer_id === c.id && AI_PRODUCTS.includes(String(o.product_interest) as any))).map((c) => String(c.id));
    } else if (s.kind === "dynamic" && s.id === "seg_g2_b2c_renewal") {
      ids = customers.filter((c) => c.kind === "person" && ents.some((e) => e.customer_id === c.id && e.status === "active" && e.ends_on && String(e.ends_on) >= TODAY && String(e.ends_on) <= plus60)).map((c) => String(c.id));
    } else {
      ids = members.filter((m) => m.segment_id === s.id).map((m) => String(m.customer_id));
      s.match_count = ids.length;
      continue;
    }
    for (const id of ids) members.push({ tenant_id: T, segment_id: s.id, customer_id: id, added_at: vn("2026-11-23", "06:00"), added_by: "system" });
    s.match_count = ids.length;
    s.last_computed_at = vn("2026-11-23", "06:00");
  }
}

export const extraOrder: string[] = [];
