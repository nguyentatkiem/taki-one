/**
 * Fixtures bổ sung của nhóm màn G3 (xem docs/DEV_GUIDE.md). Chỉ nhóm G3 sửa file này.
 * Trả về các dòng cần chèn thêm theo bảng; extraOrder liệt kê bảng mới do migration 053_g3.sql tạo.
 *
 * Media minh hoạ (S17): ảnh có quyền rõ ràng, một ảnh chờ license (amber), một ảnh hết hạn license đang
 * dùng trong bài "Lựa chọn AI Agent" (preflight phải chặn, T050), một ảnh trang trí có alt rỗng hợp lệ (T051),
 * một ảnh thiếu alt. Tệp minh hoạ không có bytes thật: storage_ref dạng fixture:// và API trả ảnh SVG giữ chỗ.
 */
import { P, S, T, U } from "../core";
import { daysAgo, hoursAgo, sha, type Row } from "../util";

export const extraOrder: string[] = ["refresh_decisions"];

export function tables(): Record<string, Row[]> {
  const tn = T.taki;
  const asset = (id: string, filename: string, mime: string, extra: Row = {}): Row => ({
    id, tenant_id: tn, project_id: P.academy, site_id: S.academy, filename, mime_type: mime, bytes: 184_320, width: 1600, height: 900,
    checksum: sha(`asset:${id}`), storage_ref: `fixture://${tn}/assets/${id}`, alt_text: null, caption: null,
    license_type: "owned", license_ref: null, license_expires: null, rights_status: "cleared", scan_status: "clean",
    uploaded_by: U.nam, creator: "Đội thiết kế TAKI (minh hoạ)", decorative: false, version: 1, created_at: daysAgo(30), updated_at: daysAgo(5), ...extra
  });
  const assets: Row[] = [
    asset("ast_so_do_quy_trinh", "so-do-4-buoc-chon-ai-agent.png", "image/png", { alt_text: "Sơ đồ bốn bước chọn AI Agent: liệt kê việc lặp lại, xác định dữ liệu, người duyệt, rủi ro", caption: "Khung 4 câu hỏi của chuyên gia", bytes: 212_480, width: 1600, height: 1000 }),
    asset("ast_lop_hoc", "lop-hoc-ai-agent-thuc-hanh.jpg", "image/jpeg", { alt_text: "Học viên thực hành dựng agent trên máy tính trong lớp học", license_type: "licensed", license_ref: "HĐ-ẢNH-2026-014 (minh hoạ)", license_expires: "2027-06-30", creator: "Studio ảnh đối tác (minh hoạ)", bytes: 486_912, width: 2400, height: 1600, uploaded_by: U.my }),
    asset("ast_bang_crm", "bang-dieu-khien-crm.png", "image/png", { alt_text: "Bảng điều khiển CRM với các giai đoạn phễu bán hàng", bytes: 156_000, width: 1440, height: 900 }),
    asset("ast_doi_sales_hop", "doi-sales-hop-giao-ban.jpg", "image/jpeg", { alt_text: "Đội sales họp giao ban buổi sáng", license_type: "stock", license_ref: "STOCK-77812 (minh hoạ)", license_expires: "2026-10-31", rights_status: "expired", creator: "Thư viện ảnh stock (minh hoạ)", bytes: 398_336, width: 2000, height: 1333, updated_at: daysAgo(1) }),
    asset("ast_logo_doi_tac", "logo-doi-tac-hoi-thao.png", "image/png", { alt_text: "Logo đối tác đồng tổ chức hội thảo", license_type: "unknown", rights_status: "pending", creator: null, bytes: 48_128, width: 800, height: 400, uploaded_by: U.thu }),
    asset("ast_nen_trang_tri", "nen-hoa-van-trang-tri.webp", "image/webp", { alt_text: "", decorative: true, bytes: 36_864, width: 1920, height: 400 }),
    asset("ast_infographic_ai", "infographic-tim-kiem-ai.png", "image/png", { alt_text: null, caption: "Điều gì thay đổi khi người dùng hỏi AI", bytes: 302_080, width: 1200, height: 2400 }),
    { ...asset("ast_beta_banner", "banner-doi-tra.png", "image/png", { alt_text: "Banner chính sách đổi trả 7 ngày" }), tenant_id: T.beta, project_id: P.beta, site_id: S.beta, uploaded_by: U.thanh, storage_ref: `fixture://${T.beta}/assets/ast_beta_banner` }
  ];
  const variant = (id: string, asset_id: string, label: string, width: number, height: number, format: string, bytes: number, tenant: string = tn): Row => ({ id, tenant_id: tenant, asset_id, label, width, height, format, bytes, storage_ref: `fixture://${tenant}/assets/${asset_id}/${label}` });
  const usage = (id: string, asset_id: string, content_id: string, revision_id: string | null, block_id: string | null): Row => ({ id, tenant_id: tn, asset_id, content_id, revision_id, block_id });
  return {
    assets,
    asset_variants: [
      variant("av_lop_hoc_thumb", "ast_lop_hoc", "thumb-480", 480, 320, "webp", 28_672),
      variant("av_lop_hoc_og", "ast_lop_hoc", "og-1200x630", 1200, 630, "jpeg", 112_640),
      variant("av_so_do_thumb", "ast_so_do_quy_trinh", "thumb-480", 480, 300, "webp", 22_528)
    ],
    asset_usages: [
      usage("au_ai_so_do", "ast_so_do_quy_trinh", "cnt_ai_agent", "rev_ai_3", "b4"),
      usage("au_ai_doi_sales", "ast_doi_sales_hop", "cnt_ai_agent", "rev_ai_3", "b5"),
      usage("au_crm_bang", "ast_bang_crm", "cnt_crm_guide", "rev_crm_1", "b2"),
      usage("au_auto_lop", "ast_lop_hoc", "cnt_automation_sales", "rev_auto_1", "b2"),
      usage("au_seo_info", "ast_infographic_ai", "cnt_seo_ai_search", "rev_seo_1", "b2")
    ],
    refresh_decisions: [
      { id: "rfd_su_kien_defer", tenant_id: tn, project_id: P.academy, site_id: S.academy, url: "https://demo.taki.vn/su-kien/", content_id: null, action: "defer", reason: "Trang sự kiện giảm theo mùa (cuối năm ít hội thảo); xem lại sau kỳ tháng 12", defer_until: "2026-12-31", evidence: { clicks_current: 1350, clicks_previous: 1500 }, result_ref: null, created_by: U.lan, created_at: hoursAgo(30) }
    ]
  };
}
