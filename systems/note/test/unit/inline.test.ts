import { it, expect } from 'vitest';
import { parseInline, inlineToHtml, stripInline, toggleWrap, hasInline } from '../../src/core/inline';

it('F02: phân tích định dạng trong dòng', () => {
  const html = inlineToHtml(parseInline('Gửi **email *chào* mừng** qua `SMTP` và [hướng dẫn](https://vd.vn) ~~cũ~~ [[SOP]] a*b'));
  expect(html).toBe('Gửi <strong>email <em>chào</em> mừng</strong> qua <code>SMTP</code> và <a href="https://vd.vn">hướng dẫn</a> <s>cũ</s> <a href="#/item/">SOP</a> a*b');
  expect(stripInline('**Đậm** và *nghiêng*')).toBe('Đậm và nghiêng');
  expect(inlineToHtml(parseInline('<script>x</script> **<b>**'))).toBe('&lt;script&gt;x&lt;/script&gt; <strong>&lt;b&gt;</strong>');
  expect(inlineToHtml(parseInline('[x](javascript:alert(1))'))).not.toContain('href="javascript');
  expect(hasInline('không có gì')).toBe(false);
});
it('F02: bật/tắt bọc vùng chọn', () => {
  const a = toggleWrap('xin chào bạn', 4, 8, '**');
  expect(a.text).toBe('xin **chào** bạn');
  expect(toggleWrap(a.text, a.start, a.end, '**').text).toBe('xin chào bạn');
});
