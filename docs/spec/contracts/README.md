# Hợp đồng thiết kế

OpenAPI có 109 path và 123 operation nội bộ. Các command rủi ro chính có schema; phần còn lại gắn requires-module-dto, phải hoàn thiện trước code production. Không có endpoint provider thật hoặc credential.

JSON Schema chỉ kiểm tra hình dạng đầu ra agent; permission, evidence tồn tại, scope và human gates phải kiểm tra server. Fixtures là synthetic, rule pack live=false; không là bộ tính pháp lý hoàn chỉnh. verify_fixtures.py kiểm tra số học và invariants fixture, không là test của ứng dụng đã triển khai.
