-- TAKI SEO AGENT OS · migration 053 · bảng bổ sung của nhóm màn G3 (chỉ nhóm G3 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().

SELECT taki_enable_rls();
