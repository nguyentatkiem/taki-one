/**
 * Xương sống dữ liệu minh hoạ TAKI WORKSPACE: doanh nghiệp, tài khoản, phòng ban, thành viên, hội thoại, dự án,
 * kỳ mục tiêu, cộng đồng, cấu hình quản trị. Tên người và số liệu là giả định, không phải nhân sự thật.
 * Module nhóm (modules/gN.ts) bổ sung tin nhắn, tệp, công việc, họp, bài viết, hiệu suất, AI, phê duyệt.
 */
import { scryptSync } from "node:crypto";
import { fold } from "@taki/domain";
import { vn, type Row } from "./util";
import { C, D, M, P, PER, T, BETA, CYCLE } from "./ids";

/** Mật khẩu chung của mọi tài khoản minh hoạ (chỉ APP_MODE=demo); hiển thị trên trang đăng nhập bản demo. */
export const DEMO_PASSWORD = "Taki@2026demo";
/** Mã xác thực hai bước của bản demo (tài khoản bật MFA và thao tác cần xác thực lại). */
export const DEMO_MFA_CODE = "246810";

/** Hash scrypt định dạng scrypt$N$r$p$salt$hash; tính một lần vì mọi tài khoản demo cùng mật khẩu. */
export function hashPassword(pw: string, salt = "taki-workspace-demo"): string {
  const N = 16384, r = 8, p = 1;
  const h = scryptSync(pw, salt, 32, { N, r, p }).toString("hex");
  return `scrypt$${N}$${r}$${p}$${salt}$${h}`;
}
let cachedHash: string | null = null;
function demoHash(): string {
  return (cachedHash ??= hashPassword(DEMO_PASSWORD));
}

interface Person {
  key: string;
  full: string;
  short: string;
  email: string;
  dept: string;
  title: string;
  roles: string[];
  manager?: string;
  mfa?: boolean;
  presence?: string;
  skills?: string[];
  bio?: string;
  ext?: string;
  color?: string;
  joined?: string;
}

const COLORS = ["#1260E8", "#16835C", "#B86B08", "#7A4CC2", "#0E7C86", "#C23C49", "#3D5A80", "#8A5A00", "#2F6F3E", "#5B4BB7"];

/** Nhân vật chính của kịch bản (khớp ảnh giao diện) + nhân sự các phòng. */
export const PEOPLE: Person[] = [
  // Ban Giám đốc
  { key: "trung", full: "Phạm Đức Trung", short: "Đức Trung", email: "trung@taki.demo", dept: "bgd", title: "Giám đốc điều hành", roles: ["director"], mfa: true, presence: "busy", skills: ["Chiến lược", "Vận hành"], bio: "Điều hành hoạt động chung, phê duyệt kế hoạch và ngân sách các phòng.", ext: "1001" },
  { key: "hanh", full: "Vũ Thị Hạnh", short: "Thị Hạnh", email: "hanh@taki.demo", dept: "bgd", title: "Trợ lý Giám đốc", roles: ["employee"], manager: "trung", ext: "1002" },
  // Marketing
  { key: "nam", full: "Nguyễn Hoàng Nam", short: "Hoàng Nam", email: "nam@taki.demo", dept: "mkt", title: "Trưởng phòng Marketing", roles: ["team_lead"], manager: "trung", presence: "online", skills: ["Kế hoạch truyền thông", "Quảng cáo số", "Quản lý đội nhóm"], bio: "Phụ trách chiến lược truyền thông và các chiến dịch tăng trưởng của công ty.", ext: "1034" },
  { key: "minhanh", full: "Nguyễn Minh Anh", short: "Minh Anh", email: "minhanh@taki.demo", dept: "mkt", title: "Trưởng nhóm Nội dung", roles: ["employee"], manager: "nam", presence: "online", skills: ["Viết nội dung", "Kế hoạch chiến dịch", "Phân tích dữ liệu"], bio: "Phụ trách đề cương, thông điệp và kế hoạch nội dung cho các chiến dịch Marketing.", ext: "1035" },
  { key: "thuha", full: "Trần Thu Hà", short: "Thu Hà", email: "thuha@taki.demo", dept: "mkt", title: "Chuyên viên Nội dung", roles: ["employee"], manager: "nam", presence: "online", skills: ["Biên tập", "Kịch bản video"], ext: "1036" },
  { key: "khanhlinh", full: "Lê Khánh Linh", short: "Khánh Linh", email: "khanhlinh@taki.demo", dept: "mkt", title: "Chuyên viên Quảng cáo số", roles: ["employee"], manager: "nam", presence: "away", skills: ["Quảng cáo Facebook", "TikTok"], ext: "1037" },
  { key: "quocvu", full: "Đặng Quang Vũ", short: "Quang Vũ", email: "quangvu@taki.demo", dept: "mkt", title: "Thiết kế đồ hoạ", roles: ["employee"], manager: "nam", presence: "online", skills: ["Thiết kế", "Key visual"], ext: "1038" },
  { key: "mailinh", full: "Phan Mai Linh", short: "Mai Linh", email: "mailinh@taki.demo", dept: "mkt", title: "Chuyên viên Sự kiện", roles: ["employee"], manager: "nam", presence: "offline", ext: "1039" },
  { key: "duclong", full: "Hồ Đức Long", short: "Đức Long", email: "duclong@taki.demo", dept: "mkt", title: "Chuyên viên SEO", roles: ["employee"], manager: "nam", presence: "online", ext: "1040" },
  { key: "quynh", full: "Bùi Ngọc Quỳnh", short: "Ngọc Quỳnh", email: "quynh@taki.demo", dept: "mkt", title: "Chuyên viên Mạng xã hội", roles: ["employee"], manager: "minhanh", presence: "online", ext: "1041" },
  { key: "tuan", full: "Lý Minh Tuấn", short: "Minh Tuấn", email: "tuan@taki.demo", dept: "mkt", title: "Dựng video", roles: ["employee"], manager: "nam", presence: "busy", ext: "1042" },
  { key: "phuongthao", full: "Ngô Phương Thảo", short: "Phương Thảo", email: "phuongthao@taki.demo", dept: "mkt", title: "Chuyên viên Email Marketing", roles: ["employee"], manager: "minhanh", ext: "1043" },
  { key: "hieu", full: "Trịnh Văn Hiếu", short: "Văn Hiếu", email: "hieu@taki.demo", dept: "mkt", title: "Phân tích dữ liệu Marketing", roles: ["employee"], manager: "nam", ext: "1044" },
  { key: "yen", full: "Đỗ Hải Yến", short: "Hải Yến", email: "yen@taki.demo", dept: "mkt", title: "Thực tập sinh Marketing", roles: ["employee"], manager: "minhanh", joined: "2026-10-01", ext: "1045" },
  // Kinh doanh
  { key: "quocanh", full: "Trương Quốc Anh", short: "Quốc Anh", email: "quocanh@taki.demo", dept: "kd", title: "Trưởng phòng Kinh doanh", roles: ["team_lead"], manager: "trung", presence: "online", ext: "1101" },
  { key: "kd1", full: "Nguyễn Thành Công", short: "Thành Công", email: "thanhcong@taki.demo", dept: "kd", title: "Chuyên viên Tư vấn", roles: ["employee"], manager: "quocanh", ext: "1102" },
  { key: "kd2", full: "Phạm Thu Trang", short: "Thu Trang", email: "thutrang@taki.demo", dept: "kd", title: "Chuyên viên Tư vấn", roles: ["employee"], manager: "quocanh", ext: "1103" },
  { key: "kd3", full: "Lê Văn Đạt", short: "Văn Đạt", email: "vandat@taki.demo", dept: "kd", title: "Chuyên viên Tư vấn", roles: ["employee"], manager: "quocanh", ext: "1104" },
  { key: "kd4", full: "Hoàng Thị Mai", short: "Thị Mai", email: "thimai@taki.demo", dept: "kd", title: "Chăm sóc khách hàng", roles: ["employee"], manager: "quocanh", ext: "1105" },
  { key: "kd5", full: "Vũ Minh Khôi", short: "Minh Khôi", email: "minhkhoi@taki.demo", dept: "kd", title: "Chuyên viên Tư vấn", roles: ["employee"], manager: "quocanh", ext: "1106" },
  { key: "kd6", full: "Đinh Thảo Vy", short: "Thảo Vy", email: "thaovy@taki.demo", dept: "kd", title: "Chăm sóc khách hàng", roles: ["employee"], manager: "quocanh", ext: "1107" },
  { key: "kd7", full: "Tạ Quang Minh", short: "Quang Minh", email: "quangminh@taki.demo", dept: "kd", title: "Chuyên viên Tư vấn", roles: ["employee"], manager: "quocanh", ext: "1108" },
  { key: "kd8", full: "Cao Bích Ngọc", short: "Bích Ngọc", email: "bichngoc@taki.demo", dept: "kd", title: "Điều phối đại lý", roles: ["employee"], manager: "quocanh", ext: "1109" },
  { key: "kd9", full: "Lương Gia Bảo", short: "Gia Bảo", email: "giabao@taki.demo", dept: "kd", title: "Chuyên viên Tư vấn", roles: ["employee"], manager: "quocanh", ext: "1110" },
  // Đào tạo
  { key: "lananh", full: "Nguyễn Lan Anh", short: "Lan Anh", email: "lananh@taki.demo", dept: "dt", title: "Trưởng phòng Đào tạo", roles: ["team_lead"], manager: "trung", presence: "in_meeting", skills: ["Thiết kế khoá học", "Huấn luyện"], ext: "1201" },
  { key: "dt1", full: "Phạm Quốc Bảo", short: "Quốc Bảo", email: "quocbao@taki.demo", dept: "dt", title: "Chuyên viên Thiết kế khoá học", roles: ["employee"], manager: "lananh", ext: "1202" },
  { key: "dt2", full: "Trần Diệu Linh", short: "Diệu Linh", email: "dieulinh@taki.demo", dept: "dt", title: "Trợ giảng", roles: ["employee"], manager: "lananh", ext: "1203" },
  { key: "dt3", full: "Lê Hữu Phước", short: "Hữu Phước", email: "huuphuoc@taki.demo", dept: "dt", title: "Chuyên viên Học liệu", roles: ["employee"], manager: "lananh", ext: "1204" },
  { key: "dt4", full: "Võ Thanh Tâm", short: "Thanh Tâm", email: "thanhtam@taki.demo", dept: "dt", title: "Điều phối lớp học", roles: ["employee"], manager: "lananh", ext: "1205" },
  { key: "dt5", full: "Đoàn Khánh Huyền", short: "Khánh Huyền", email: "khanhhuyen@taki.demo", dept: "dt", title: "Chăm sóc học viên", roles: ["employee"], manager: "lananh", ext: "1206" },
  { key: "dt6", full: "Mai Xuân Hoà", short: "Xuân Hoà", email: "xuanhoa@taki.demo", dept: "dt", title: "Trợ giảng", roles: ["employee"], manager: "lananh", ext: "1207" },
  // Sản phẩm
  { key: "duy", full: "Trần Quốc Duy", short: "Quốc Duy", email: "duy@taki.demo", dept: "sp", title: "Trưởng phòng Sản phẩm", roles: ["team_lead"], manager: "trung", presence: "online", skills: ["Quản lý sản phẩm", "Nghiên cứu người dùng"], ext: "1301" },
  { key: "sp1", full: "Kiều Minh Châu", short: "Minh Châu", email: "minhchau@taki.demo", dept: "sp", title: "Chuyên viên Sản phẩm", roles: ["employee"], manager: "duy", ext: "1302" },
  { key: "sp2", full: "Hà Đức Thịnh", short: "Đức Thịnh", email: "ducthinh@taki.demo", dept: "sp", title: "Thiết kế trải nghiệm", roles: ["employee"], manager: "duy", ext: "1303" },
  { key: "sp3", full: "Phùng Thị Lan", short: "Thị Lan", email: "thilan@taki.demo", dept: "sp", title: "Chuyên viên Nghiên cứu", roles: ["employee"], manager: "duy", ext: "1304" },
  // Công nghệ
  { key: "huy", full: "Nguyễn Quang Huy", short: "Quang Huy", email: "huy@taki.demo", dept: "cn", title: "Quản trị hệ thống", roles: ["it_admin"], manager: "trung", mfa: true, presence: "online", skills: ["Bảo mật", "Hạ tầng"], ext: "1401" },
  { key: "cn1", full: "Lâm Tuấn Kiệt", short: "Tuấn Kiệt", email: "tuankiet@taki.demo", dept: "cn", title: "Kỹ sư phần mềm", roles: ["employee"], manager: "huy", ext: "1402" },
  { key: "cn2", full: "Đào Thị Nga", short: "Thị Nga", email: "thinga@taki.demo", dept: "cn", title: "Hỗ trợ kỹ thuật", roles: ["employee"], manager: "huy", ext: "1403" },
  // Nhân sự
  { key: "ngoclinh", full: "Lê Ngọc Linh", short: "Ngọc Linh", email: "ngoclinh@taki.demo", dept: "ns", title: "Trưởng phòng Nhân sự", roles: ["hr", "hr_reviewer"], manager: "trung", presence: "online", skills: ["Tuyển dụng", "Đánh giá hiệu suất"], ext: "1501" },
  { key: "maiphuong", full: "Lê Mai Phương", short: "Mai Phương", email: "maiphuong@taki.demo", dept: "ns", title: "Chuyên viên Nhân sự", roles: ["hr"], manager: "ngoclinh", presence: "online", ext: "1502" },
  { key: "baongoc", full: "Trần Bảo Ngọc", short: "Bảo Ngọc", email: "baongoc@taki.demo", dept: "ns", title: "Chuyên viên Truyền thông nội bộ", roles: ["comms"], manager: "ngoclinh", presence: "online", ext: "1503" },
  { key: "ns1", full: "Ngô Thị Thu", short: "Thị Thu", email: "thithu@taki.demo", dept: "ns", title: "Chuyên viên Hành chính", roles: ["employee"], manager: "ngoclinh", ext: "1504" },
  // Tài chính
  { key: "thuy", full: "Đỗ Thanh Thuỷ", short: "Thanh Thuỷ", email: "thuy@taki.demo", dept: "tc", title: "Kế toán trưởng", roles: ["team_lead"], manager: "trung", presence: "busy", ext: "1601" },
  { key: "tc1", full: "Vương Thị Hồng", short: "Thị Hồng", email: "thihong@taki.demo", dept: "tc", title: "Kế toán", roles: ["employee"], manager: "thuy", ext: "1602" },
  { key: "tc2", full: "Phan Văn Lộc", short: "Văn Lộc", email: "vanloc@taki.demo", dept: "tc", title: "Kế toán thanh toán", roles: ["employee"], manager: "thuy", ext: "1603" }
];

export const DEPARTMENTS: { key: string; code: string; name: string; head: string; color: string }[] = [
  { key: "bgd", code: "BGD", name: "Ban Giám đốc", head: "trung", color: "#142B50" },
  { key: "mkt", code: "MKT", name: "Marketing", head: "nam", color: "#1260E8" },
  { key: "kd", code: "KD", name: "Kinh doanh", head: "quocanh", color: "#16835C" },
  { key: "dt", code: "DT", name: "Đào tạo", head: "lananh", color: "#B86B08" },
  { key: "sp", code: "SP", name: "Sản phẩm", head: "duy", color: "#7A4CC2" },
  { key: "cn", code: "CN", name: "Công nghệ", head: "huy", color: "#0E7C86" },
  { key: "ns", code: "NS", name: "Nhân sự", head: "ngoclinh", color: "#C23C49" },
  { key: "tc", code: "TC", name: "Tài chính", head: "thuy", color: "#3D5A80" }
];

/** Khách ngoài doanh nghiệp (đối tác sản xuất TVC): chỉ vào nhóm được chỉ định, có ngày hết hạn. */
export const GUEST = { key: "khoa", full: "Nguyễn Anh Khoa", short: "Anh Khoa", email: "khoa@partner.demo", company: "Đối tác sản xuất TVC", expires: "2027-01-31" };

const uid = (key: string) => `usr_${key}`;

export function memberRow(p: Person, i: number): Row {
  return {
    id: M(p.key),
    tenant_id: T,
    user_id: uid(p.key),
    employee_code: `TK${String(i + 1).padStart(3, "0")}`,
    full_name: p.full,
    display_name: p.short,
    email: p.email,
    phone_ext: p.ext ?? null,
    avatar_url: null,
    avatar_color: p.color ?? COLORS[i % COLORS.length],
    title: p.title,
    department_id: D(p.dept),
    branch_id: "br_hn",
    manager_id: p.manager ? M(p.manager) : null,
    work_location: "Văn phòng Hà Nội",
    timezone: "Asia/Ho_Chi_Minh",
    work_hours: "08:30 - 17:30",
    bio: p.bio ?? null,
    skills: p.skills ?? [],
    contact_methods: ["chat", "call", "email", "phone_ext"],
    kind: "employee",
    guest_company: null,
    guest_expires_at: null,
    status: "active",
    presence: p.presence ?? "offline",
    presence_note: null,
    presence_updated_at: vn("2026-11-24", "08:40"),
    joined_at: p.joined ?? "2024-03-01",
    offboarded_at: null,
    search_text: fold(`${p.full} ${p.short} ${p.email} ${p.title} ${(p.skills ?? []).join(" ")}`),
    created_at: vn("2024-03-01"),
    updated_at: vn("2026-11-20"),
    version: 1
  };
}

export function worldTables(): Record<string, Row[]> {
  const created = vn("2024-03-01");
  const tenants: Row[] = [
    {
      id: T, name: "TAKI Academy (dữ liệu minh hoạ)", short_name: "TAKI Academy", slug: "taki", email_domain: "taki.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true,
      settings: {
        edit_window_minutes: 15, recall_window_minutes: 15, max_file_mb: 250, scanner_online: true, external_share_allowed: false, mfa_required: false, block_anomalous_login: true,
        mention_all_limit_per_hour: 2, culture_values: ["Tỉnh trước, tiền sau", "Chủ động", "Hợp tác", "Tận tâm với học viên", "Học hỏi mỗi ngày"],
        sso: { enabled: false, provider: "Microsoft 365", note: "Chưa cấu hình nhà cung cấp SSO; bật sau khi xác minh" }, enter_to_send_default: true
      },
      created_at: created, version: 1
    },
    { id: BETA, name: "Công ty Beta (kiểm thử cách ly)", short_name: "Beta", slug: "beta", email_domain: "beta.demo", timezone: "Asia/Ho_Chi_Minh", status: "active", is_demo: true, settings: { edit_window_minutes: 15, max_file_mb: 100, scanner_online: true, external_share_allowed: false, culture_values: ["Chính trực"] }, created_at: created, version: 1 }
  ];
  const hash = demoHash();
  const users: Row[] = [
    ...PEOPLE.map((p) => ({ id: uid(p.key), name: p.full, email: p.email, status: "active", password_hash: hash, mfa_enabled: Boolean(p.mfa), is_service: false, created_at: created })),
    { id: uid(GUEST.key), name: GUEST.full, email: GUEST.email, status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: created },
    { id: "usr_beta_an", name: "Trần Văn An", email: "an@beta.demo", status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: created },
    { id: "usr_offboarded", name: "Phạm Văn Cường", email: "cuong@taki.demo", status: "active", password_hash: hash, mfa_enabled: false, is_service: false, created_at: created }
  ];
  const departments = DEPARTMENTS.map((d) => ({ id: D(d.key), tenant_id: T, code: d.code, name: d.name, parent_id: d.key === "bgd" ? null : D("bgd"), head_member_id: M(d.head), color: d.color, created_at: created }));
  departments.push({ id: "dep_beta_ops", tenant_id: BETA, code: "VH", name: "Vận hành", parent_id: null, head_member_id: "mem_beta_an", color: "#16835C", created_at: created });
  const branches = [
    { id: "br_hn", tenant_id: T, name: "Văn phòng Hà Nội", address: "Hà Đông, Hà Nội", timezone: "Asia/Ho_Chi_Minh" },
    { id: "br_hcm", tenant_id: T, name: "Văn phòng TP.HCM", address: "Quận 3, TP.HCM", timezone: "Asia/Ho_Chi_Minh" },
    { id: "br_beta", tenant_id: BETA, name: "Trụ sở Beta", address: null, timezone: "Asia/Ho_Chi_Minh" }
  ];
  const members: Row[] = PEOPLE.map(memberRow);
  // Một số nhân sự ở chi nhánh TP.HCM
  for (const m of members) if (["mem_kd6", "mem_kd7", "mem_kd8", "mem_kd9", "mem_dt6"].includes(String(m.id))) { m.branch_id = "br_hcm"; m.work_location = "Văn phòng TP.HCM"; }
  members.push({
    id: M(GUEST.key), tenant_id: T, user_id: uid(GUEST.key), employee_code: null, full_name: GUEST.full, display_name: GUEST.short, email: GUEST.email, phone_ext: null, avatar_url: null, avatar_color: "#8A5A00",
    title: "Đạo diễn sản xuất (khách)", department_id: null, branch_id: null, manager_id: null, work_location: null, timezone: "Asia/Ho_Chi_Minh", work_hours: null, bio: null, skills: [], contact_methods: ["chat"],
    kind: "guest", guest_company: GUEST.company, guest_expires_at: vn(GUEST.expires, "23:59"), status: "active", presence: "offline", presence_note: null, presence_updated_at: null, joined_at: "2026-11-10", offboarded_at: null,
    search_text: fold(`${GUEST.full} ${GUEST.short} ${GUEST.email}`), created_at: vn("2026-11-10"), updated_at: vn("2026-11-10"), version: 1
  });
  // Nhân viên đã nghỉ việc (giữ lịch sử, không đăng nhập được)
  members.push({
    id: "mem_cuong", tenant_id: T, user_id: "usr_offboarded", employee_code: "TK099", full_name: "Phạm Văn Cường", display_name: "Văn Cường", email: "cuong@taki.demo", phone_ext: null, avatar_url: null, avatar_color: "#5B4BB7",
    title: "Chuyên viên Tư vấn (đã nghỉ)", department_id: D("kd"), branch_id: "br_hn", manager_id: M("quocanh"), work_location: null, timezone: "Asia/Ho_Chi_Minh", work_hours: null, bio: null, skills: [], contact_methods: [],
    kind: "employee", guest_company: null, guest_expires_at: null, status: "offboarded", presence: "offline", presence_note: null, presence_updated_at: null, joined_at: "2025-02-10", offboarded_at: vn("2026-10-31", "17:30"),
    search_text: fold("Phạm Văn Cường Văn Cường"), created_at: vn("2025-02-10"), updated_at: vn("2026-10-31"), version: 2
  });
  // Doanh nghiệp Beta: kiểm thử cách ly; anh Khoa là nhân viên Beta và khách của TAKI (chọn doanh nghiệp khi đăng nhập)
  members.push(
    { id: "mem_beta_an", tenant_id: BETA, user_id: "usr_beta_an", employee_code: "BT001", full_name: "Trần Văn An", display_name: "Văn An", email: "an@beta.demo", phone_ext: null, avatar_url: null, avatar_color: "#16835C", title: "Giám đốc", department_id: "dep_beta_ops", branch_id: "br_beta", manager_id: null, work_location: null, timezone: "Asia/Ho_Chi_Minh", work_hours: null, bio: null, skills: [], contact_methods: ["chat"], kind: "employee", guest_company: null, guest_expires_at: null, status: "active", presence: "online", presence_note: null, presence_updated_at: null, joined_at: "2023-01-01", offboarded_at: null, search_text: fold("Trần Văn An"), created_at: created, updated_at: created, version: 1 },
    { id: "mem_beta_khoa", tenant_id: BETA, user_id: uid(GUEST.key), employee_code: "BT002", full_name: GUEST.full, display_name: GUEST.short, email: GUEST.email, phone_ext: null, avatar_url: null, avatar_color: "#8A5A00", title: "Đạo diễn", department_id: "dep_beta_ops", branch_id: "br_beta", manager_id: "mem_beta_an", work_location: null, timezone: "Asia/Ho_Chi_Minh", work_hours: null, bio: null, skills: [], contact_methods: ["chat"], kind: "employee", guest_company: null, guest_expires_at: null, status: "active", presence: "offline", presence_note: null, presence_updated_at: null, joined_at: "2024-05-01", offboarded_at: null, search_text: fold(GUEST.full), created_at: created, updated_at: created, version: 1 }
  );

  const memberships: Row[] = [
    ...PEOPLE.map((p) => ({ id: `ms_${p.key}`, tenant_id: T, user_id: uid(p.key), member_id: M(p.key), roles: p.roles, kind: "employee", status: "active", valid_from: "2024-03-01", valid_to: null, created_at: created, updated_at: created, version: 1 })),
    { id: "ms_khoa", tenant_id: T, user_id: uid(GUEST.key), member_id: M(GUEST.key), roles: ["guest"], kind: "guest", status: "active", valid_from: "2026-11-10", valid_to: "2027-02-01", created_at: vn("2026-11-10"), updated_at: vn("2026-11-10"), version: 1 },
    { id: "ms_cuong", tenant_id: T, user_id: "usr_offboarded", member_id: "mem_cuong", roles: ["employee"], kind: "employee", status: "revoked", valid_from: "2025-02-10", valid_to: "2026-11-01", created_at: created, updated_at: vn("2026-10-31"), version: 2 },
    { id: "ms_beta_an", tenant_id: BETA, user_id: "usr_beta_an", member_id: "mem_beta_an", roles: ["director", "it_admin"], kind: "employee", status: "active", valid_from: "2023-01-01", valid_to: null, created_at: created, updated_at: created, version: 1 },
    { id: "ms_beta_khoa", tenant_id: BETA, user_id: uid(GUEST.key), member_id: "mem_beta_khoa", roles: ["employee"], kind: "employee", status: "active", valid_from: "2024-05-01", valid_to: null, created_at: created, updated_at: created, version: 1 }
  ];

  const prefsDefault = { mention: { in_app: true, push: true, email: false }, task: { in_app: true, push: true, email: true }, approval: { in_app: true, push: true, email: true }, calendar: { in_app: true, push: true, email: false }, system: { in_app: true, push: false, email: false }, announcement: { in_app: true, push: true, email: true } };
  const notification_prefs: Row[] = members.filter((m) => m.status !== "offboarded").map((m) => ({
    tenant_id: m.tenant_id, member_id: m.id, channels: prefsDefault, quiet_enabled: m.id === M("minhanh") || m.id === M("nam"), quiet_start: "22:00", quiet_end: "07:00", focus_until: null, hide_on_lockscreen: true, enter_to_send: true, language: "vi", appearance: "light", updated_at: vn("2026-11-01"), version: 1
  }));

  return { tenants, users, departments, branches, members, memberships, notification_prefs };
}

/** Danh sách member id theo phòng (dùng cho hội thoại, bài viết, thông báo bắt buộc). */
export function deptMembers(dept: string): string[] {
  return PEOPLE.filter((p) => p.dept === dept).map((p) => M(p.key));
}
export const ALL_EMPLOYEES = PEOPLE.map((p) => M(p.key));

interface ConvSpec { id: string; kind: string; name: string | null; description?: string; purpose?: string; conventions?: string; icon?: string; owner: string; admins?: string[]; members: string[]; history?: string; department?: string; project?: string; allowGuests?: boolean; created: string; dmKey?: string }

const POLICY_DEFAULT = { add_member: ["owner", "admin"], remove_member: ["owner", "admin"], edit_info: ["owner", "admin"], pin: ["owner", "admin", "member"], create_card: ["owner", "admin", "member"], announce_all: ["owner", "admin"], archive: ["owner"] };

export const CONVERSATIONS: ConvSpec[] = [
  { id: C.marketing, kind: "group", name: "Marketing", description: "Trao đổi, phối hợp và triển khai các hoạt động marketing của công ty.", purpose: "Điều phối chiến dịch và nội dung Marketing", conventions: "Tin quan trọng dùng luồng; việc cần làm tạo thẻ công việc; không gửi tệp khách hàng ra ngoài nhóm.", icon: "users", owner: "nam", admins: ["minhanh"], members: deptMembers("mkt"), department: "mkt", created: "2024-03-05" },
  { id: C.dmNamMinhAnh, kind: "dm", name: null, owner: "nam", members: [M("nam"), M("minhanh")], created: "2024-04-01", dmKey: [M("minhanh"), M("nam")].sort().join(":") },
  { id: C.dmNamThuHa, kind: "dm", name: null, owner: "nam", members: [M("nam"), M("thuha")], created: "2024-04-02", dmKey: [M("nam"), M("thuha")].sort().join(":") },
  { id: C.dmNamTrung, kind: "dm", name: null, owner: "nam", members: [M("nam"), M("trung")], created: "2024-05-01", dmKey: [M("nam"), M("trung")].sort().join(":") },
  { id: C.dmMinhAnhThuHa, kind: "dm", name: null, owner: "minhanh", members: [M("minhanh"), M("thuha")], created: "2024-05-01", dmKey: [M("minhanh"), M("thuha")].sort().join(":") },
  { id: C.tet, kind: "group", name: "Dự án Chiến dịch Tết 2027", description: "Nhóm dự án chiến dịch Tết 2027: brief, key visual, TVC, landing và kế hoạch truyền thông.", purpose: "Triển khai chiến dịch Tết 2027", icon: "rocket", owner: "nam", admins: ["minhanh"], members: [M("nam"), M("minhanh"), M("thuha"), M("khanhlinh"), M("quocvu"), M("tuan"), M("quocanh"), M("duy")], project: P.tet, created: "2026-11-01" },
  { id: C.abs, kind: "group", name: "Dự án ABS", description: "Triển khai hệ thống ABS và đề cương đào tạo nội bộ.", icon: "rocket", owner: "nam", admins: ["lananh"], members: [M("nam"), M("minhanh"), M("thuha"), M("lananh"), M("dt1"), M("duy"), M("huy")], project: P.abs, created: "2026-10-15" },
  { id: C.kinhDoanh, kind: "public_channel", name: "Phòng Kinh doanh", description: "Kênh chung của phòng Kinh doanh: số liệu tuần, chính sách bán hàng, hỗ trợ đại lý.", icon: "users", owner: "quocanh", members: [...deptMembers("kd"), M("nam"), M("trung")], department: "kd", created: "2024-03-05" },
  { id: C.taiLieu, kind: "public_channel", name: "Tài liệu & Quy trình", description: "Thông báo cập nhật tài liệu, quy trình và biểu mẫu dùng chung.", icon: "file", owner: "ngoclinh", admins: ["huy"], members: ALL_EMPLOYEES, created: "2024-03-02" },
  { id: C.toanCongTy, kind: "public_channel", name: "Toàn công ty", description: "Kênh thông báo chung cho toàn bộ nhân viên.", icon: "building", owner: "trung", admins: ["ngoclinh", "baongoc"], members: ALL_EMPLOYEES, history: "full", created: "2024-03-01" },
  { id: C.bgd, kind: "private_channel", name: "Ban lãnh đạo", description: "Kênh riêng của ban lãnh đạo và trưởng phòng.", icon: "lock", owner: "trung", members: [M("trung"), M("quocanh"), M("lananh"), M("duy"), M("thuy"), M("ngoclinh")], created: "2024-03-01" },
  { id: C.tvc, kind: "group", name: "Sản xuất TVC Tết", description: "Phối hợp với đối tác sản xuất TVC Tết 2027. Có khách bên ngoài doanh nghiệp.", icon: "video", owner: "nam", members: [M("nam"), M("minhanh"), M("tuan"), M("quocvu"), M(GUEST.key)], allowGuests: true, created: "2026-11-10" },
  { id: C.daoTao, kind: "group", name: "Đào tạo nội bộ AI", description: "Chuẩn bị chương trình đào tạo ứng dụng AI trong công việc cho toàn công ty.", icon: "book", owner: "lananh", admins: ["ngoclinh"], members: [M("lananh"), M("dt1"), M("dt2"), M("ngoclinh"), M("nam"), M("huy"), M("baongoc")], created: "2026-10-20" }
];

export function conversationTables(): Record<string, Row[]> {
  const conversations: Row[] = [];
  const conversation_members: Row[] = [];
  for (const c of CONVERSATIONS) {
    const created = vn(c.created, "08:30");
    conversations.push({
      id: c.id, tenant_id: T, kind: c.kind, dm_key: c.dmKey ?? null, name: c.name, description: c.description ?? null, purpose: c.purpose ?? null, conventions: c.conventions ?? null, icon: c.icon ?? null,
      owner_member_id: M(c.owner), history_policy: c.history ?? "since_join", status: "active", department_id: c.department ? D(c.department) : null, project_id: c.project ?? null, meeting_id: null,
      policy: POLICY_DEFAULT, allow_guests: Boolean(c.allowGuests), last_seq: 0, last_message_at: null, last_message_preview: null, last_sender_member_id: null,
      created_by: M(c.owner), created_at: created, updated_at: created, archived_at: null, version: 1
    });
    for (const mid of c.members) {
      const role = mid === M(c.owner) ? "owner" : (c.admins ?? []).map(M).includes(mid) ? "admin" : mid === M(GUEST.key) ? "guest" : "member";
      conversation_members.push({
        id: `cm_${c.id.replace(/^cv_/, "")}_${mid.replace(/^mem_/, "")}`, tenant_id: T, conversation_id: c.id, member_id: mid, role, joined_at: mid === M(GUEST.key) ? vn("2026-11-10", "09:00") : created, left_at: null, removed_by: null,
        history_from_seq: 1, notify_level: "all", muted_until: null, pinned_at: null, marked_unread: false, last_read_seq: 0, last_delivered_seq: 0, last_read_at: null, draft_body: null, draft_updated_at: null
      });
    }
  }
  return { conversations, conversation_members };
}

export const PROJECTS = [
  { id: P.tet, code: "TET27", name: "Chiến dịch Tết 2027", description: "Chiến dịch truyền thông Tết 2027: brief, key visual, TVC, landing, KOL và kế hoạch truyền thông đa kênh.", dept: "mkt", owner: "nam", start: "2026-11-01", end: "2027-01-31", prefix: "CT", color: "#1260E8", conv: C.tet, members: ["nam", "minhanh", "thuha", "khanhlinh", "quocvu", "tuan", "quocanh", "duy"], managers: ["nam"], allowDirect: true },
  { id: P.abs, code: "ABS", name: "Triển khai ABS Q4/2026", description: "Hoàn thiện đề cương ABS, đào tạo và triển khai hệ thống ABS toàn công ty trong quý IV.", dept: "mkt", owner: "nam", start: "2026-10-15", end: "2026-12-31", prefix: "ABS", color: "#16835C", conv: C.abs, members: ["nam", "minhanh", "thuha", "lananh", "dt1", "duy", "huy"], managers: ["nam", "lananh"], allowDirect: false },
  { id: P.mktQ4, code: "MKQ4", name: "Marketing Q4/2026", description: "Việc định kỳ của phòng Marketing trong quý IV: báo cáo tuần, ngân sách, landing page.", dept: "mkt", owner: "nam", start: "2026-10-01", end: "2026-12-31", prefix: "MK", color: "#B86B08", conv: C.marketing, members: ["nam", "minhanh", "thuha", "khanhlinh", "quocvu", "mailinh", "duclong", "quynh", "tuan", "phuongthao", "hieu", "yen"], managers: ["nam"], allowDirect: true },
  { id: P.daoTao, code: "DTAI", name: "Đào tạo nội bộ: Ứng dụng AI trong công việc", description: "Chương trình đào tạo 4 học phần cho toàn bộ nhân viên.", dept: "dt", owner: "lananh", start: "2026-11-01", end: "2026-12-15", prefix: "DT", color: "#7A4CC2", conv: C.daoTao, members: ["lananh", "dt1", "dt2", "ngoclinh", "nam", "huy", "baongoc"], managers: ["lananh"], allowDirect: true }
];

export function projectTables(): Record<string, Row[]> {
  const projects: Row[] = PROJECTS.map((p) => ({
    id: p.id, tenant_id: T, code: p.code, name: p.name, description: p.description, department_id: D(p.dept), owner_member_id: M(p.owner), start_date: p.start, end_date: p.end, status: "active",
    allow_direct_complete: p.allowDirect, visibility: "members", task_prefix: p.prefix, task_seq: 0, color: p.color, conversation_id: p.conv, created_by: M(p.owner), created_at: vn(p.start, "08:00"), updated_at: vn("2026-11-20"), version: 1
  }));
  const project_members: Row[] = PROJECTS.flatMap((p) => p.members.map((k) => ({ tenant_id: T, project_id: p.id, member_id: M(k), role: p.managers.includes(k) ? "manager" : "member", starred: k === "nam" && p.id === P.tet, added_at: vn(p.start, "08:00") })));
  return { projects, project_members };
}

export function settingsTables(): Record<string, Row[]> {
  const at = vn("2026-11-01");
  const goal_periods: Row[] = [
    { id: PER.oct, tenant_id: T, code: "2026-10", label: "Tháng 10/2026", start_date: "2026-10-01", end_date: "2026-10-31", status: "closed" },
    { id: PER.nov, tenant_id: T, code: "2026-11", label: "Tháng 11/2026", start_date: "2026-11-01", end_date: "2026-11-30", status: "open" },
    { id: PER.dec, tenant_id: T, code: "2026-12", label: "Tháng 12/2026", start_date: "2026-12-01", end_date: "2026-12-31", status: "open" }
  ];
  const review_cycles: Row[] = [
    { id: CYCLE.oct, tenant_id: T, name: "Đánh giá tháng 10/2026", period_id: PER.oct, start_date: "2026-10-25", end_date: "2026-11-05", status: "closed", created_by: M("ngoclinh"), created_at: vn("2026-10-20") },
    { id: CYCLE.nov, tenant_id: T, name: "Đánh giá tháng 11/2026", period_id: PER.nov, start_date: "2026-11-20", end_date: "2026-12-05", status: "active", created_by: M("ngoclinh"), created_at: vn("2026-11-18") }
  ];
  const ai_budgets: Row[] = [
    { tenant_id: T, month: "2026-10", limit_vnd: 1_000_000, spent_vnd: 268_000, updated_at: vn("2026-10-31", "23:00") },
    { tenant_id: T, month: "2026-11", limit_vnd: 1_000_000, spent_vnd: 320_000, updated_at: vn("2026-11-24", "09:00") }
  ];
  const retention_policies: Row[] = [
    { tenant_id: T, data_type: "chat", months: 24, note: "Tin nhắn và tệp trong chat", updated_by: M("huy"), updated_at: at },
    { tenant_id: T, data_type: "files", months: 24, note: "Kho tệp và phiên bản tài liệu", updated_by: M("huy"), updated_at: at },
    { tenant_id: T, data_type: "recordings", months: 6, note: "Bản ghi họp và transcript", updated_by: M("huy"), updated_at: at },
    { tenant_id: T, data_type: "reviews", months: 60, note: "Đánh giá hiệu suất đã chốt", updated_by: M("ngoclinh"), updated_at: at },
    { tenant_id: T, data_type: "audit", months: 84, note: "Nhật ký quản trị và truy cập", updated_by: M("huy"), updated_at: at },
    { tenant_id: T, data_type: "ai", months: 12, note: "Lịch sử tác vụ AI (đầu vào đã giảm dữ liệu)", updated_by: M("huy"), updated_at: at }
  ];
  const integrations: Row[] = [
    { id: "int_m365", tenant_id: T, kind: "microsoft365", name: "Microsoft 365", description: "Đồng bộ tài khoản, lịch và tệp.", status: "not_connected", scopes: [], evaluation_note: "Cần đánh giá API, quyền và hợp đồng trước khi bật", secret_ref: null, webhook_secret_ref: null, connected_by: null, connected_at: null, last_sync_at: null, created_at: at, updated_at: at, version: 1 },
    { id: "int_google", tenant_id: T, kind: "google_workspace", name: "Google Workspace", description: "Đồng bộ tài khoản, lịch, Drive.", status: "not_connected", scopes: [], evaluation_note: null, secret_ref: null, webhook_secret_ref: null, connected_by: null, connected_at: null, last_sync_at: null, created_at: at, updated_at: at, version: 1 },
    { id: "int_jira", tenant_id: T, kind: "jira", name: "Jira Software", description: "Liên kết dự án, nhiệm vụ và tiến độ.", status: "not_connected", scopes: [], evaluation_note: null, secret_ref: null, webhook_secret_ref: null, connected_by: null, connected_at: null, last_sync_at: null, created_at: at, updated_at: at, version: 1 },
    { id: "int_hrm", tenant_id: T, kind: "hrm", name: "Hệ thống nhân sự (HRM)", description: "Đồng bộ phòng ban, chức danh, nghỉ việc. Gửi thẻ thông báo vào chat.", status: "evaluating", scopes: ["employees.read"], evaluation_note: "Đang đánh giá API và quyền của hệ thống đích", secret_ref: null, webhook_secret_ref: null, connected_by: null, connected_at: null, last_sync_at: null, created_at: at, updated_at: at, version: 1 }
  ];
  const communities: Row[] = [
    { id: "cmt_ai", tenant_id: T, name: "AI ứng dụng", description: "Chia sẻ kinh nghiệm, công cụ và ứng dụng AI để tăng hiệu quả công việc.", topics: ["AI", "Công cụ", "Tự động hoá"], icon: "bot", color: "#1260E8", join_policy: "open", created_by: M("huy"), created_at: vn("2026-06-01"), archived_at: null, version: 1 },
    { id: "cmt_mkt", tenant_id: T, name: "Marketing", description: "Không gian trao đổi về chiến lược, chiến dịch, nội dung và các hoạt động marketing.", topics: ["Chiến dịch", "Nội dung"], icon: "megaphone", color: "#7A4CC2", join_policy: "open", created_by: M("nam"), created_at: vn("2024-06-01"), archived_at: null, version: 1 },
    { id: "cmt_culture", tenant_id: T, name: "Văn hoá TAKI", description: "Chia sẻ câu chuyện, hoạt động văn hoá, gắn kết và giá trị con người TAKI.", topics: ["Văn hoá", "Gắn kết"], icon: "heart", color: "#C23C49", join_policy: "open", created_by: M("baongoc"), created_at: vn("2024-03-10"), archived_at: null, version: 1 },
    { id: "cmt_dx", tenant_id: T, name: "Chuyển đổi số", description: "Thảo luận quy trình số hoá và công cụ làm việc mới.", topics: ["Quy trình", "Công cụ"], icon: "cpu", color: "#16835C", join_policy: "request", created_by: M("huy"), created_at: vn("2025-01-10"), archived_at: null, version: 1 },
    { id: "cmt_ideas", tenant_id: T, name: "Sáng kiến cùng phát triển", description: "Đề xuất sáng kiến cải tiến công việc và sản phẩm.", topics: ["Sáng kiến"], icon: "lightbulb", color: "#B86B08", join_policy: "open", created_by: M("duy"), created_at: vn("2025-04-10"), archived_at: null, version: 1 }
  ];
  const cmembers = (id: string, keys: string[], manager: string) => keys.map((k) => ({ tenant_id: T, community_id: id, member_id: M(k), role: k === manager ? "manager" : "member", status: "active", joined_at: vn("2026-06-01") }));
  const everyone = PEOPLE.map((p) => p.key);
  const community_members: Row[] = [
    ...cmembers("cmt_ai", ["huy", "nam", "minhanh", "thuha", "lananh", "dt1", "duy", "sp1", "cn1", "baongoc", "hieu", "khanhlinh", "trung"], "huy"),
    ...cmembers("cmt_mkt", PEOPLE.filter((p) => p.dept === "mkt" || p.dept === "kd").map((p) => p.key), "nam"),
    ...cmembers("cmt_culture", everyone, "baongoc"),
    ...cmembers("cmt_dx", ["huy", "cn1", "cn2", "duy", "sp2", "trung"], "huy"),
    ...cmembers("cmt_ideas", ["duy", "sp1", "sp2", "sp3", "nam", "lananh", "quocanh"], "duy")
  ];
  return { goal_periods, review_cycles, ai_budgets, retention_policies, integrations, communities, community_members };
}

export const DEMO_LOGINS = [
  { email: "nam@taki.demo", name: "Nguyễn Hoàng Nam", role: "Trưởng phòng Marketing (trưởng nhóm)", note: "Nhân vật chính của kịch bản" },
  { email: "minhanh@taki.demo", name: "Nguyễn Minh Anh", role: "Trưởng nhóm Nội dung (nhân viên)", note: "Người nhận việc đề cương ABS" },
  { email: "thuha@taki.demo", name: "Trần Thu Hà", role: "Chuyên viên Nội dung", note: "" },
  { email: "trung@taki.demo", name: "Phạm Đức Trung", role: "Giám đốc điều hành", note: "Có MFA; không tự đọc chat riêng" },
  { email: "ngoclinh@taki.demo", name: "Lê Ngọc Linh", role: "Nhân sự + quyền đọc đánh giá", note: "" },
  { email: "maiphuong@taki.demo", name: "Lê Mai Phương", role: "Nhân sự (không có quyền đọc đánh giá cá nhân)", note: "" },
  { email: "baongoc@taki.demo", name: "Trần Bảo Ngọc", role: "Truyền thông nội bộ", note: "" },
  { email: "huy@taki.demo", name: "Nguyễn Quang Huy", role: "Quản trị kỹ thuật", note: "Có MFA; không đọc nội dung tin nhắn" },
  { email: "khoa@partner.demo", name: "Nguyễn Anh Khoa", role: "Khách (TAKI) + nhân viên (Beta)", note: "Chọn doanh nghiệp khi đăng nhập" }
];
