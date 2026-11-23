/**
 * Fixtures bổ sung của nhóm G2 (cổng nhân viên, phê duyệt, nhận log chấm công). Dữ liệu minh hoạ, không phải người thật.
 * - device_identity_maps: mã chấm công trên máy (= mã nhân viên) → employment, theo hiệu lực.
 * - device_webhook_keys: khoá ký webhook theo connector (secret_ref demo://, bí mật suy ra trong demo, không lưu thô).
 * - mock_device_buffer: log còn nằm trong bộ nhớ thiết bị, chưa đẩy lên server (adapter mock phát lại khi đồng bộ):
 *   máy TP.HCM mất kết nối từ 05:58 nên log sáng 02/12 của đội HCM còn trong máy (T034, P01).
 * - device_sync_runs: lịch sử đồng bộ gần nhất (HN thành công 09:15, HCM thất bại vì thiết bị không phản hồi).
 */
import { buildEmployees, LE, T } from "../world";
import { vn, type Row } from "../util";

export const extraOrder: string[] = [
  "device_webhook_keys",
  "mock_device_buffer",
  "profile_change_requests",
  "beneficiary_change_requests",
  "clock_event_proofs",
  "clock_explanations",
  "device_sync_runs",
  "event_reconciliations"
];

export function tables(): Record<string, Row[]> {
  const emps = buildEmployees().filter((e) => e.entity === LE && e.status !== "prehire");
  const maps: Row[] = [];
  for (const e of emps) {
    const until = e.last_work_date ?? null;
    if (e.device === "dev_hn_01") {
      maps.push({ id: `dim_hn01_${e.code}`, tenant_id: T, device_id: "dev_hn_01", device_user_code: e.code, employment_id: e.employment_id, valid_from: e.hire_date, valid_to: until });
      // máy khuôn mặt tầng 4 dùng chế độ thẻ (sinh trắc học tắt), cùng mã chấm công
      maps.push({ id: `dim_hn02_${e.code}`, tenant_id: T, device_id: "dev_hn_02", device_user_code: e.code, employment_id: e.employment_id, valid_from: e.hire_date, valid_to: until });
    }
    if (e.device === "dev_hcm_01") maps.push({ id: `dim_hcm01_${e.code}`, tenant_id: T, device_id: "dev_hcm_01", device_user_code: e.code, employment_id: e.employment_id, valid_from: e.hire_date, valid_to: until });
  }

  // Bộ nhớ máy TP.HCM: log sáng 02/12 của người đang làm (thiết bị không hướng vào/ra)
  const buffer: Row[] = [];
  const hcm = emps.filter((e) => e.device === "dev_hcm_01" && (e.status === "active" || e.status === "exiting"));
  hcm.forEach((e, i) => {
    const minute = 50 + ((i * 7) % 38); // 07:50 → 08:27, tất định
    const hh = minute >= 60 ? "08" : "07";
    const mm = String(minute % 60).padStart(2, "0");
    buffer.push({ id: `mdb_hcm_${e.code}`, tenant_id: T, connector_id: "con_dev_hcm", device_id: "dev_hcm_01", device_event_id: `dev_hcm_01-b${String(i + 1).padStart(3, "0")}`, user_code: e.code, occurred_at: vn("2026-12-02", `${hh}:${mm}`), direction: "unknown", raw: `${e.code};2026-12-02 ${hh}:${mm}:00;CARD` });
  });
  // Bộ nhớ máy Hà Nội: 2 log sau watermark 09:12 (ra phòng máy chủ rồi quay lại)
  buffer.push(
    { id: "mdb_hn_nv101_out", tenant_id: T, connector_id: "con_dev_hn", device_id: "dev_hn_01", device_event_id: "dev_hn_01-b0001", user_code: "NV101", occurred_at: new Date(Date.parse(vn("2026-12-02", "09:14")) + 5_000).toISOString(), direction: "out", raw: "NV101;2026-12-02 09:14:05;OUT" },
    { id: "mdb_hn_nv101_in", tenant_id: T, connector_id: "con_dev_hn", device_id: "dev_hn_01", device_event_id: "dev_hn_01-b0002", user_code: "NV101", occurred_at: new Date(Date.parse(vn("2026-12-02", "09:19")) + 40_000).toISOString(), direction: "in", raw: "NV101;2026-12-02 09:19:40;IN" }
  );

  const created = vn("2026-01-05");
  return {
    device_identity_maps: maps,
    device_webhook_keys: [
      { id: "dwk_con_dev_hn_1", tenant_id: T, connector_id: "con_dev_hn", secret_ref: "demo://con_dev_hn/v1", key_version: 1, status: "active", created_at: created },
      { id: "dwk_con_dev_hcm_1", tenant_id: T, connector_id: "con_dev_hcm", secret_ref: "demo://con_dev_hcm/v1", key_version: 1, status: "active", created_at: created }
    ],
    mock_device_buffer: buffer,
    device_sync_runs: [
      { id: "dsr_hn_20261202_0915", tenant_id: T, legal_entity_id: LE, connector_id: "con_dev_hn", device_id: null, job_id: null, status: "done", checkpoint_from: "seq:48180", checkpoint_to: "seq:48211", replay_from: vn("2026-12-02", "08:45"), replay_to: vn("2026-12-02", "09:15"), overlap_minutes: 30, fetched_count: 31, new_count: 9, duplicate_count: 22, unmapped_count: 0, device_results: [{ device_id: "dev_hn_01", reachable: true, fetched: 31, new: 9, duplicates: 22 }, { device_id: "dev_hn_02", reachable: true, fetched: 0, new: 0, duplicates: 0 }], error: null, reason: "Đồng bộ định kỳ 15 phút", requested_by: "system", created_at: vn("2026-12-02", "09:15"), started_at: vn("2026-12-02", "09:15"), finished_at: vn("2026-12-02", "09:15") },
      { id: "dsr_hcm_20261202_0600", tenant_id: T, legal_entity_id: LE, connector_id: "con_dev_hcm", device_id: null, job_id: null, status: "failed", checkpoint_from: "seq:11873", checkpoint_to: null, replay_from: vn("2026-12-01", "17:22"), replay_to: null, overlap_minutes: 30, fetched_count: 0, new_count: 0, duplicate_count: 0, unmapped_count: 0, device_results: [{ device_id: "dev_hcm_01", reachable: false, error: "Thiết bị không phản hồi từ 05:58" }], error: "Thiết bị không phản hồi; dữ liệu sáng 02/12 của TP.HCM chưa về", reason: "Đồng bộ định kỳ 15 phút", requested_by: "system", created_at: vn("2026-12-02", "06:00"), started_at: vn("2026-12-02", "06:00"), finished_at: vn("2026-12-02", "06:01") }
    ],
    profile_change_requests: [],
    beneficiary_change_requests: [],
    clock_event_proofs: [],
    clock_explanations: [],
    event_reconciliations: []
  };
}
