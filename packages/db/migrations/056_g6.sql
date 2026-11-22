-- TAKI SEO AGENT OS · migration 056 · bảng bổ sung của nhóm màn G6 (chỉ nhóm G6 sửa file này)
-- Bảng mới phải có tenant_id; khoá ngoại theo cặp (tenant_id, id). Kết thúc bằng taki_enable_rls().

SELECT taki_enable_rls();
