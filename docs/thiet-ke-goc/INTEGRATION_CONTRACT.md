# Hợp đồng adapter v1

Endpoint đề xuất là hợp đồng **mới của repo tổng**, chưa được xác minh tồn tại trong 9 ứng dụng.

`GET <TAKI_MODULE_API_URL>/api/taki/v1/summary`

Máy chủ gửi `Authorization: Bearer <server-side token>` nếu đã cấu hình. Không truyền cookie trình duyệt, header người dùng, query tự do hoặc token của repo khác. Adapter cần tự xác thực token và kiểm tra tenant trước khi truy vấn dữ liệu; kiểm tra tenant ở gateway chỉ là lớp phòng vệ bổ sung.

## Payload

```json
{
  "schemaVersion": "1.0",
  "moduleId": "crm",
  "tenantId": "tenant-issued-by-your-platform",
  "updatedAt": "2026-11-25T00:00:00Z",
  "metrics": [
    {"key": "new_customers", "label": "Khách hàng mới tháng 11", "value": 1248, "unit": "count"}
  ]
}
```

Đây là ví dụ, không phải số liệu thật. JSON Schema trong `schema/summary.schema.json`. `moduleId` thuộc registry; `tenantId` phải trùng `TAKI_TENANT_ID`. Tối đa 20 chỉ số, key không trùng nhau, label tối đa 120 ký tự, value là số hữu hạn, unit là `VND`, `count` hoặc `percent`. Percent biểu diễn 87.6 cho 87,6%, không dùng 0.876.

Token chỉ có quyền đọc dữ liệu tối thiểu. Không trả lương cá nhân, lịch sử chat, số tài khoản, nội dung hợp đồng hoặc dữ liệu khách hàng chi tiết vào summary. V1 chỉ có một tenant cố định cho một instance; không dùng cho SaaS đa tenant trước khi xây IAM và cô lập dữ liệu.

## Registry và biến môi trường

| Module ID | Prefix | Repo |
|---|---|---|
| crm | TAKI_CRM | taki-crm |
| orders | TAKI_ORDERS | taki-order-contract-payment-os |
| partners | TAKI_PARTNERS | taki-partner-affiliate-os |
| people | TAKI_PEOPLE | taki-people-os |
| workspace | TAKI_WORKSPACE | taki-workspace |
| knowledge | TAKI_KNOWLEDGE | taki-knowledge-os |
| ads | TAKI_ADS | taki-ads-ai-os |
| seo | TAKI_SEO | taki-seo-agent-os |
| video | TAKI_VIDEO | taki-video-agent |

Mỗi prefix dùng `_UI_URL`, `_API_URL`, `_TOKEN`. URL giao diện và URL API tách biệt. API URL là base path, gateway nối `/api/taki/v1/summary`; không truyền URL đã bao gồm endpoint này. Ví dụ API_URL `https://service.example.com/bridge` tạo request `/bridge/api/taki/v1/summary`.

## Trạng thái

- `not_configured`: chưa có API_URL; không gọi mạng, metrics rỗng.
- `connected`: request HTTP 200, JSON hợp lệ, đúng hợp đồng, module và tenant.
- `error`: lỗi truyền tải, HTTP, schema hoặc tenant; metrics rỗng. Không tự chuyển sang demo.

Gateway tổng hợp song song 9 request, giữ cache 15 giây, gộp các request dashboard đồng thời. Không cộng các metrics cùng tên giữa nguồn vì chưa biết ngữ nghĩa hoặc trùng lặp. `updatedAt` là thời điểm nguồn tạo snapshot; UI hiển thị để người dùng tự nhận biết độ mới. Chưa có policy SLA/staleness cho từng ứng dụng.

Transport chỉ GET, không tự theo redirect, giới hạn response 256 KiB, timeout HTTP 5 giây sau khi phân giải DNS. DNS lookup hiện theo resolver hệ điều hành, chưa có deadline riêng. IP đã kiểm tra được pin khi mở socket để tránh DNS rebinding. Chặn mạng riêng/link-local theo cấu hình mặc định. TLS xác minh chứng chỉ mặc định của Node; không tắt xác minh TLS.

`ALLOW_PRIVATE_UPSTREAMS=true` chỉ dành cho fixture/local trên hạ tầng kiểm soát; mở đường tới private HTTP nên không bật cho deployment mặc định. V0.1 không có allowlist IP tinh chỉnh cho hạ tầng nội bộ.

## Thử adapter minh họa — không thay cho tích hợp thật

Trong một terminal riêng, tự đặt `DEMO_ADAPTER_TOKEN` vào môi trường và chạy `node examples/adapter.mjs`. Fixture lắng nghe `127.0.0.1:4174`, trả dữ liệu giả có nhãn FIXTURE. Không dùng token ví dụ trong production.

Ở `.env` của gateway, cấu hình API URL `http://127.0.0.1:4174`, `TAKI_CRM_TOKEN` trùng token fixture, `TAKI_TENANT_ID=demo-taki` và `ALLOW_PRIVATE_UPSTREAMS=true`. Khởi động lại gateway, kiểm tra kết nối. Test này chỉ chứng minh hợp đồng transport; không chứng minh `taki-crm` đã tích hợp.

## SSO và thao tác ghi

Không gửi session/token qua query string của URL launcher. OIDC cần IdP đáng tin cậy, Authorization Code + PKCE, redirect URI chính xác, nonce/state, xác minh issuer/audience và quyền tại backend.

V1 không có endpoint ghi vào app thật. Khi bổ sung cần kiểm tra permission, idempotency key, optimistic concurrency, giới hạn giá trị, xác nhận hành động nhạy cảm và audit log có actor/tenant/source/timestamp/correlation_id. Không chuyển API phê duyệt demo thành endpoint thanh toán thật.
