-- TAKI SEO AGENT OS · migration 055 · bảng bổ sung của nhóm màn G5 (chỉ nhóm G5 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().

SELECT taki_enable_rls();
