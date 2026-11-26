# Theme TAKI ONE (v1)

Chuẩn hình ảnh lấy từ `design/concepts/*.png` (xem A01, B05, C03, D03, F01, I01). Mục tiêu: khi app nằm trong khung TAKI ONE (`html[data-taki-embed="1"]`, xem BRIDGE_CONTRACT mục 4), mọi trang của 9 app nhìn như cùng một phần mềm với vỏ. Mở app độc lập thì giữ giao diện cũ.

## Token

| Token | Giá trị |
|---|---|
| Font | `"Be Vietnam Pro", Inter, -apple-system, "Segoe UI", sans-serif` (Google Fonts: Be Vietnam Pro 400/500/600/700/800) |
| Nền trang | `#f0f5fc` |
| Chữ chính / phụ | `#142544` / `#5d6d86` |
| Viền | `#dce5f1` |
| Màu chính | `#0755ec`, hover `#0647c9` |
| Gradient chính | `linear-gradient(115deg, #073af0, #0786fa 65%, #00d6df)` |
| Gradient hero | `radial-gradient(ellipse at 100% 0, #00e3dd80, transparent 60%), linear-gradient(115deg, #102ba2, #0667ee 66%, #04a9d5)` |
| Ô icon 4 màu (xoay vòng theo thứ tự thẻ) | xanh dương `linear-gradient(135deg,#1e6bff,#0a4fe0)`, xanh lá `linear-gradient(135deg,#22c58b,#0fa572)`, tím `linear-gradient(135deg,#8b6cff,#5b3df5)`, cyan `linear-gradient(135deg,#22d3ee,#0aa5c8)` |
| Thành công / cảnh báo / nguy hiểm | `#12a56f` nền `#e6f7ef` · `#c27803` nền `#fff4dc` · `#e5384f` nền `#ffeef0` |
| Bo góc | thẻ 18px · nút, ô nhập 12px · badge 999px · hero 22px |
| Bóng thẻ | `0 8px 24px rgba(18,45,85,.06)` |

## Thành phần (khi nhúng)

1. **Nền và chữ:** body nền `#f0f5fc`, font như trên, tiêu đề đậm 700–800, chữ số dùng `font-variant-numeric: tabular-nums`.
2. **Đầu trang thành hero:** khối tiêu đề trang chung của app (h1 + mô tả + nút hành động, thường là component PageHeader / page-title) hiển thị thành băng hero: nền gradient hero, chữ trắng, h1 26–30px weight 800, mô tả trắng 85%, padding 22–28px, bo 22px, bóng `0 14px 30px #005ae521`, cách nội dung dưới 18px. Nút chính trong hero: nền trắng chữ `#0755ec`; nút phụ: nền `#ffffff1f` viền `#ffffff40` chữ trắng. Breadcrumb/eyebrow trong hero màu trắng 75%. Badge "dữ liệu minh hoạ" trong hero: nền `#ffffff26` chữ trắng.
3. **Thẻ (Card/Panel):** nền trắng, viền `#dce5f1`, bo 18px, bóng thẻ. Tiêu đề thẻ 16–17px weight 700.
4. **Thẻ chỉ số (KPI/Stat):** bố cục ngang: ô icon 52–56px bo 16px dùng gradient 4 màu xoay vòng (thẻ 1 xanh dương, 2 xanh lá, 3 tím, 4 cyan), icon trắng; bên phải nhãn 13px màu chữ phụ, giá trị 28–32px weight 800 màu `#142544`, dòng so sánh 12px (tăng xanh lá, giảm đỏ). Nếu thẻ của app không có icon, dùng icon sẵn có của app (lucide-react) theo nghĩa chỉ số, hoặc chữ cái đầu.
5. **Nút:** chính dùng gradient chính, chữ trắng, weight 700, cao ≥ 44px, bo 12px, bóng `0 7px 18px #0755ec25`. Phụ: nền trắng, viền `#dce5f1`, chữ `#142544`. Nguy hiểm: nền `#ffeef0` chữ `#e5384f`.
6. **Tab trong trang / segmented:** nền `#e5ecf7` bo 12px, tab đang chọn nền trắng chữ `#0755ec` bóng nhẹ.
7. **Bảng:** đầu bảng nền `#f7f9fc`, chữ 11px in hoa `#6b7b92` letter-spacing .4px; dòng cao ~48px; hover `#f6faff`; số căn phải.
8. **Badge trạng thái:** hình viên thuốc, 12px weight 600, cặp màu thành công/cảnh báo/nguy hiểm/xanh `#e9f1ff` chữ `#0755ec`.
9. **Ô nhập, select:** nền trắng, viền `#cdd9e9`, bo 12px, cao ≥ 44px, focus viền `#0755ec` + vòng `0 0 0 3px #0755ec22`.
10. **Biểu đồ:** màu chuỗi theo thứ tự `#0755ec`, `#12b886`, `#7c5cff`, `#12c2e9`, `#f59f00`.

## Cách làm trong từng app

- Ưu tiên đổi **token** của design-system/Tailwind (CSS variables trong globals.css hoặc package design-system) dưới selector `html[data-taki-embed="1"]`, rồi mới sửa từng component qua thuộc tính `data-taki-*` ổn định (ví dụ `data-taki-hero`, `data-taki-kpi`, `data-taki-card`). Không viết selector phụ thuộc thứ tự DOM mong manh.
- Nạp font Be Vietnam Pro (Next.js: `next/font/google` hoặc `<link>`; Vite: `<link>` trong index.html). Nếu không tải được font thì rơi về Inter/hệ thống, không vỡ bố cục.
- Không đổi bố cục, dữ liệu, quyền hay hành vi của trang. Mở độc lập phải y như cũ.
- Màn hình hẹp (≤ 800px): hero padding 18px, h1 22px, thẻ KPI 2 cột hoặc 1 cột, không tràn ngang.
