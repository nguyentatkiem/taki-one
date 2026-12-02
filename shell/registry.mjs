/**
 * Danh bạ 10 hệ thống trong systems/. Thêm hệ thống mới: thêm một dòng ở đây và triển khai docs/BRIDGE_CONTRACT.md.
 * kind "next": Fastify API + Next.js web (8 app cùng khung). kind "vite": TAKI VIDEO AGENT (Vite + Postgres Docker).
 * kind "note": TAKI ONE NOTE (web Vite tĩnh + dịch vụ đồng bộ Node thuần, npm).
 */
export const MODULES = [
  { id: "crm", name: "CRM & Bán hàng", short: "CRM", group: "Kinh doanh", icon: "users", desc: "Lead, khách hàng 360, pipeline, báo giá", dir: "crm", kind: "next", webPort: 3870, apiPort: 3871, cookie: "taki_crm_sid", repo: "taki-crm" },
  { id: "orders", name: "Đơn hàng · Hợp đồng · Thanh toán", short: "Đơn hàng", group: "Kinh doanh", icon: "cart", desc: "Đơn, hợp đồng, thu tiền, công nợ", dir: "orders", kind: "next", webPort: 3890, apiPort: 3891, cookie: "taki_ocp_sid", repo: "taki-order-contract-payment-os" },
  { id: "partners", name: "Đối tác · CTV · Affiliate", short: "Đối tác", group: "Kinh doanh", icon: "handshake", desc: "Đối tác, lead giới thiệu, hoa hồng", dir: "partners", kind: "next", webPort: 3930, apiPort: 3931, cookie: "taki_pos_sid", repo: "taki-partner-affiliate-os" },
  { id: "people", name: "Nhân sự · Chấm công · Lương", short: "Nhân sự", group: "Vận hành", icon: "id", desc: "Hồ sơ, chấm công, kỳ lương, hiệu suất", dir: "people", kind: "next", webPort: 3790, apiPort: 3791, cookie: "taki_people_sid", repo: "taki-people-os" },
  { id: "workspace", name: "Workspace", short: "Workspace", group: "Vận hành", icon: "layers", desc: "Chat, bảng tin, công việc, họp, KPI", dir: "workspace", kind: "next", webPort: 3850, apiPort: 3851, cookie: "taki_ws_sid", repo: "taki-workspace" },
  { id: "knowledge", name: "Kho tri thức · DNA · SOP", short: "Tri thức", group: "Vận hành", icon: "book", desc: "Tài liệu, DNA doanh nghiệp, SOP, hỏi AI", dir: "knowledge", kind: "next", webPort: 3910, apiPort: 3911, cookie: "taki_kos_sid", repo: "taki-knowledge-os" },
  { id: "ads", name: "Ads AI", short: "Ads AI", group: "Marketing", icon: "megaphone", desc: "Chi tiêu, chiến dịch, đề xuất tối ưu", dir: "ads", kind: "next", webPort: 3560, apiPort: 3561, cookie: "taki_sid", repo: "taki-ads-ai-os" },
  { id: "seo", name: "SEO Agent", short: "SEO", group: "Marketing", icon: "search", desc: "Từ khoá, cluster, lịch biên tập, kỹ thuật", dir: "seo", kind: "next", webPort: 3770, apiPort: 3771, cookie: "taki_seo_sid", repo: "taki-seo-agent-os" },
  { id: "note", name: "TAKI ONE NOTE · Ghi chú · Freeform · Mind Map", short: "Ghi chú", group: "Vận hành", icon: "book", desc: "Trang khối, Freeform, Mind Map, CSDL, SOP", dir: "note", kind: "note", webPort: 3960, apiPort: 3961, cookie: "taki_note_sid", repo: "taki-one/systems/note" },
  { id: "video", name: "Video Agent", short: "Video", group: "Marketing", icon: "play", desc: "Xưởng video, lịch đăng, hiệu suất kênh", dir: "video", kind: "vite", webPort: 3995, apiPort: 8995, cookie: "tva_session", repo: "taki-video-agent", logoutHeaders: { "x-tva-client": "web" } }
];

/** Chỉ dùng cho test: dồn mọi API về một cổng giả lập. */
const OVERRIDE = Number(process.env.TAKI_ONE_API_OVERRIDE ?? 0);
if (OVERRIDE) for (const m of MODULES) { m.apiPort = OVERRIDE; m.webPort = OVERRIDE; }

export const SHELL_PORT = Number(process.env.TAKI_ONE_PORT ?? 4100);

export function moduleById(id) {
  return MODULES.find((m) => m.id === id) ?? null;
}
