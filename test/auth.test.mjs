import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { base32, createSessionStore, totpCode, verifyTotp } from "../shell/auth.mjs";

test("TOTP khớp bộ số chuẩn RFC 6238 (SHA1, 6 số)", () => {
  const secret = base32(Buffer.from("12345678901234567890"));
  assert.equal(secret, "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
  assert.equal(totpCode(secret, 59_000), "287082");
  assert.equal(totpCode(secret, 1_111_111_109_000), "081804");
  assert.equal(verifyTotp(secret, "287082", 59_000 + 25_000), true); // lệch 1 bước vẫn nhận
  assert.equal(verifyTotp(secret, "287082", 59_000 + 95_000), false);
  assert.equal(verifyTotp(secret, "abc", 59_000), false);
});

test("phiên lưu ra file theo băm, nạp lại được sau khởi động, xoá theo người", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ses-"));
  const a = createSessionStore(dir);
  a.set("sid-1", { email: "a@x", expiresAt: Date.now() + 60_000 });
  a.set("sid-2", { email: "b@x", expiresAt: Date.now() + 60_000 });
  a.flush();
  assert.ok(!readFileSync(join(dir, "sessions.json"), "utf8").includes("sid-1"), "không lưu mã phiên gốc");
  const b = createSessionStore(dir);
  assert.equal(b.get("sid-1").email, "a@x");
  b.dropUser("a@x");
  assert.equal(b.get("sid-1"), undefined);
  assert.equal(b.get("sid-2").email, "b@x");
  rmSync(dir, { recursive: true, force: true });
});
