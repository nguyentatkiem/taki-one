import { test } from "node:test";
import assert from "node:assert/strict";
import { validateAccess, validateFinance, validateSummary } from "../shell/bridge.mjs";

test("access hợp lệ được giữ, sai dạng thành null", () => {
  const a = validateAccess({ account: "a@x", roles: [{ key: "r", label: "Kế toán" }], can: { read: true, create: false, approve: true, export: false, admin: false }, mfa: false, sensitive: ["Công nợ"], adminPath: "/admin" });
  assert.deepEqual(a.can, { read: true, create: false, approve: true, export: false, admin: false });
  assert.equal(a.roles[0].label, "Kế toán");
  assert.equal(validateAccess({ can: { read: "yes" } }), null);
  assert.equal(validateAccess({ can: { read: true, create: true, approve: true, export: true, admin: true }, adminPath: "//evil" }).adminPath, null);
  const s = validateSummary({ schemaVersion: "1.0", moduleId: "crm", tenantId: "t", metrics: [], access: { can: {} } }, "crm");
  assert.equal(s.ok, true);
  assert.equal(s.value.access, null);
});

test("finance lọc đường dẫn xấu, tone lạ, tháng sai", () => {
  const v = validateFinance({ schemaVersion: "1.0", moduleId: "orders", totals: { receivableVnd: 10.4 }, months: [{ month: "2026-11", obligationVnd: 5 }, { month: "x" }],
    aging: [{ key: "a", label: "Chưa đến hạn", amountVnd: 3, count: 1 }], receivables: [{ orderCode: "DH-1", path: "/orders/1", tone: "boom" }, { orderCode: "DH-2", path: "https://evil" }] }, "orders");
  assert.equal(v.ok, true);
  assert.equal(v.value.totals.receivableVnd, 10);
  assert.equal(v.value.months.length, 1);
  assert.equal(v.value.receivables.length, 1);
  assert.equal(v.value.receivables[0].tone, "neutral");
  assert.equal(validateFinance({ schemaVersion: "1.0", moduleId: "crm" }, "orders").ok, false);
});
