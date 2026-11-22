# Hợp đồng máy đọc được

openapi.design.yaml mô tả các endpoint nội bộ theo 40 màn hình. Đây là bản thiết kế v0.1, chưa phải backend. Các mutation quan trọng có schema typed khởi đầu; endpoint gắn requires-module-dto bắt buộc hoàn thiện DTO và validation trước khi triển khai. Không nhận object tùy ý để ghi production.

agent-output.schema.json quy định output agent; evidence/policy/hash vẫn phải được server xác minh. demo_metrics.json là fixture minh họa cho việc dựng giao diện và kiểm tra số học, không phải dữ liệu TAKI thực.
