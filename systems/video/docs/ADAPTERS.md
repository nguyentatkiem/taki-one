# Hợp đồng adapter

Nguồn: `packages/adapters/src/contract.ts` (đặc tả mục 14). Mỗi kết nối chỉ mở chức năng mà adapter xác nhận có khả năng và quyền thực hiện.

## Capability
| Capability | Ý nghĩa | Đầu vào chính | Đầu ra chính |
|---|---|---|---|
| `discover` | Khám phá kênh, video theo chủ đề | query, platform | danh sách kèm nguồn |
| `fetch_metrics` | Lấy chỉ số có nguồn xác định | platform, external_id hoặc url | observed_at, metrics (từng chỉ số có thể null), completeness, availability |
| `generate_text` | Sinh văn bản (kịch bản, phân tích) | prompt, system, json_schema | text, json, model |
| `generate_image`, `generate_video` | Tạo media theo schema chung | prompt, kích thước, thời lượng | media_key |
| `tts` | Đọc lời thoại | text, voice, rate, out_key | media_key, duration_ms |
| `render` | Dựng video từ cảnh | scenes, width, height, out_key | media_key, checksum, duration_ms |
| `transcribe` | Bóc lời nói | media_key | transcript |
| `publish`, `poll_publish` | Gửi đăng và đối soát | idempotency_key, video_key, caption | external_post_id hoặc trạng thái đang xử lý |
| `import_manual`, `export_package` | Phương án vận hành thủ công | | |

## Giao diện adapter
```ts
interface Adapter {
  id: string; label: string; is_mock: boolean;
  declared: Capability[];                       // khai báo có thể hỗ trợ
  test(ctx): Promise<Record<Capability, { supported, verified, message }>>;
  estimate(cap, input): { amount_minor, currency, basis };   // dự trù trước khi chạy
  invoke(cap, input, ctx): Promise<{ state: 'ok'|'processing'|'unknown', output, provider_request_id, cost }>;
}
```
Lỗi chuẩn hoá bằng `AdapterError(kind)`: `timeout` (đã gửi, chưa rõ kết quả: không tự gửi lại), `auth` (chuyển kết nối `reconnect_required`), `rate_limit` (tôn trọng `retry_after_s`), `input`, `unavailable`, `provider`, `not_supported`.

## Adapter hiện có
| Adapter | Trạng thái | Ghi chú |
|---|---|---|
| `mock` | Chỉ demo và test | Mọi capability, đầu ra gắn cờ mock. Bị chặn ở workspace thật (`mockAllowed`) |
| `manual` | Thật | Xuất gói (video, caption, thumbnail, checklist) và nhập URL đã đăng; không coi tải gói là đã đăng |
| `tiktok`, `facebook` | **Chưa xác minh** | Chưa có ứng dụng OAuth đã duyệt; `test()` trả supported=false. Không mở hẹn đăng trực tiếp |
| `claude_cli` | Thật, tuỳ chọn | `LLM_PROVIDER=claude_cli`; chạy Claude CLI đã đăng nhập trên máy, cách ly cấu hình cá nhân (`--setting-sources ""`, không cấp tool) |
| `local_render`, `macos_tts` | Thật, tại máy | ffmpeg dựng MP4 1080x1920; giọng tiếng Việt của macOS |

## Thêm nền tảng hoặc nhà cung cấp mới
1. Tạo file adapter cài `Adapter`, chuẩn hoá lỗi bằng `AdapterError`, không log token.
2. Kiểm tra khả năng thật bằng tài liệu chính thức và một kết nối thực tế tại thời điểm làm; chỉ trả `verified: true` cho capability đã thử được.
3. Đăng ký bằng `registerAdapter`; viết mock riêng cho kiểm thử, tách hoàn toàn khỏi chế độ thật.
4. Bí mật lưu ở kho bí mật phía server; bảng `connections` chỉ giữ `secret_ref`. Frontend không nhận token.
5. Chỉ bật đăng production sau khi xác minh quyền và một luồng thử được chủ hệ thống cho phép.
