import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHub } from "../shell/hub.mjs";

test("trạm liên thông: chuyển đúng hệ đích, không trùng, thử lại khi lỗi", async () => {
  const dir = mkdtempSync(join(tmpdir(), "hub-"));
  const mods = [{ id: "crm", apiPort: 1 }, { id: "orders", apiPort: 2 }, { id: "partners", apiPort: 3 }];
  let crmEvents = [], ordersDown = true;
  const received = [];
  const callApp = async (port, { path, body }) => {
    if (path.startsWith("/api/taki/v1/events")) {
      if (port === 1) { const after = new URLSearchParams(path.split("?")[1]).get("after"); return { status: 200, body: { events: after ? crmEvents : [], cursor: "c" + crmEvents.length } }; }
      return { status: 200, body: { events: [], cursor: "x" } };
    }
    if (path === "/api/taki/v1/inbox") {
      if (port === 2 && ordersDown) return { status: 0, error: "ECONNREFUSED" };
      received.push({ port, id: body.event.id, source: body.event.source });
      return { status: 200, body: { ok: true, result: "created", path: "/orders/ord_1" } };
    }
    return { status: 404 };
  };
  const hub = createHub({ dataDir: dir, secret: "s".repeat(40), modules: mods, callApp, emailFor: () => "a@b" });
  await hub.tick(); // lần đầu: chỉ lấy cursor, không phát lại lịch sử
  crmEvents = [{ id: "crm:opportunity.won:opp_1", type: "opportunity.won", data: { code: "OPP-1", amountVnd: 5_000_000, customer: { name: "Cty A" } } }];
  await hub.tick();
  let st = hub.status();
  assert.equal(st.deliveries[0].status, "retrying");
  ordersDown = false;
  await hub.retry("crm:opportunity.won:opp_1", "orders");
  await hub.tick(); // cùng sự kiện xuất hiện lại không chuyển trùng
  st = hub.status();
  assert.equal(st.deliveries.length, 1);
  assert.equal(st.deliveries[0].status, "ok");
  assert.equal(st.deliveries[0].path, "/orders/ord_1");
  assert.deepEqual(received, [{ port: 2, id: "crm:opportunity.won:opp_1", source: "crm" }]);
  rmSync(dir, { recursive: true, force: true });
});
