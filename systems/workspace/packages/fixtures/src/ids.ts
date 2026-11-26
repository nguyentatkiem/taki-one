/**
 * Mã cố định của dữ liệu minh hoạ (hợp đồng giữa các nhóm màn hình). Nhóm sở hữu bảng phải tạo bản ghi với đúng mã này;
 * nhóm khác chỉ tham chiếu (ví dụ thẻ công việc trong chat trỏ tới TASK.absOutline).
 */
export const T = "tn_taki";
export const BETA = "tn_beta";

export const M = (key: string) => `mem_${key}`;
export const D = (key: string) => `dep_${key}`;

export const C = {
  marketing: "cv_marketing",
  dmNamMinhAnh: "cv_dm_nam_minhanh",
  dmNamThuHa: "cv_dm_nam_thuha",
  dmNamTrung: "cv_dm_nam_trung",
  dmMinhAnhThuHa: "cv_dm_minhanh_thuha",
  tet: "cv_tet2027",
  abs: "cv_abs",
  kinhDoanh: "cv_kinh_doanh",
  taiLieu: "cv_tai_lieu",
  toanCongTy: "cv_toan_cong_ty",
  bgd: "cv_ban_lanh_dao",
  tvc: "cv_tvc_tet",
  daoTao: "cv_dao_tao_ai"
} as const;

export const P = { tet: "prj_tet2027", abs: "prj_abs", mktQ4: "prj_mkt_q4", daoTao: "prj_dao_tao_ai" } as const;
export const PER = { oct: "per_2026_10", nov: "per_2026_11", dec: "per_2026_12" } as const;
export const CYCLE = { oct: "rc_2026_10", nov: "rc_2026_11" } as const;

/** Kịch bản xuyên nhóm (đặc tả mục 9 luồng ví dụ, ảnh M03/M04/M17-M20/M22-M28). */
export const TASK = {
  /** "Hoàn thiện đề cương ABS": Minh Anh làm, Hoàng Nam giao/nghiệm thu, đang làm 60%, hạn 24/11/2026 11:00 giờ VN ("Hạn: Hôm nay, 11:00" ở M03). Thẻ trong DM Nam-Minh Anh và nhóm ABS. */
  absOutline: "task_abs_outline",
  /** "Triển khai chiến dịch Tết 2027": thẻ trong nhóm Marketing (3/6 đầu việc, 50%). */
  tetRollout: "task_tet_rollout",
  /** "Rà soát nội dung brief với team": đã giao, chưa nhận (Minh Anh). */
  briefReview: "task_brief_review",
  /** "Cập nhật nội dung landing page": quá hạn (Minh Anh). */
  landingUpdate: "task_landing_update",
  /** "Chờ duyệt ngân sách truyền thông": bị chặn. */
  mediaBudget: "task_media_budget",
  /** "Chuẩn bị slide họp dự án Marketing": hôm nay. */
  slidePrep: "task_slide_prep"
} as const;

export const MEETING = {
  /** "Triển khai chiến dịch Tết 2027 - Marketing": thứ Năm 26/11 14:00-15:30, sắp diễn ra (M22 sảnh chờ, M37). */
  tetKickoff: "mtg_tet_kickoff",
  /** Cuộc họp đã kết thúc có transcript + biên bản nháp AI (M24): 23/11 14:00-15:30. */
  tetPlanning: "mtg_tet_planning",
  /** Họp nhanh chốt timeline hôm nay 14:00 (theo tin nhắn Hoàng Nam). */
  dailySync: "mtg_daily_sync"
} as const;

export const APPROVAL = {
  /** "Đề nghị phê duyệt kế hoạch Marketing Tết 2027" v2.0, Minh Anh gửi, Đức Trung duyệt (M28). */
  tetPlan: "apr_tet_plan",
  equipment: "apr_equipment",
  launchEvent: "apr_launch_event",
  training: "apr_training",
  budgetQ4: "apr_budget_q4"
} as const;

export const DOC = {
  /** "Kế hoạch chiến dịch Tết 2027" 3 phiên bản, quyền hạn chế nhóm Marketing (M08). */
  tetPlan: "doc_tet_plan",
  absOutline: "doc_abs_outline",
  /** Quy chế làm việc linh hoạt (trợ lý tri thức M29). */
  remotePolicy: "doc_remote_policy",
  remoteGuide: "doc_remote_guide",
  /** Bản cũ đã hết hiệu lực, mâu thuẫn với bản mới (AI nêu xung đột). */
  remotePolicyOld: "doc_remote_policy_2024",
  workRules: "doc_work_rules"
} as const;

export const ANNOUNCEMENT = {
  /** "Cập nhật Quy định làm việc của Công ty - Phiên bản 2" (M15). */
  workRulesV2: "ann_work_rules"
} as const;

export const POST = {
  absRollout: "post_abs_rollout",
  aiTraining: "post_ai_training",
  tetLaunch: "post_tet_launch"
} as const;

/** Tin nhắn nguồn cố định (G1 tạo; G3 tham chiếu source_message_id khi tạo việc từ tin nhắn). */
export const MSG = {
  /** Hoàng Nam nhờ Minh Anh hoàn thiện đề cương ABS (DM), nguồn của TASK.absOutline. */
  absRequest: "msg_abs_request",
  /** Hoàng Nam trong nhóm Marketing: "Minh Anh, em giúp hoàn thiện đề cương chiến dịch Tết 2027…" (M20, chưa tạo việc). */
  tetOutlineAsk: "msg_tet_outline_ask",
  /** Gốc luồng "Kế hoạch chiến dịch Tết 2027" trong nhóm Marketing (M05). */
  tetThreadRoot: "msg_tet_thread_root",
  /** Thu Hà cập nhật brief chiến dịch trong nhóm Marketing (M04, có tệp). */
  briefUpdate: "msg_brief_update"
} as const;

export const POLL = { teamOuting: "poll_team_outing" } as const;
