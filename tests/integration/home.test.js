// The "Днес" home endpoint: one call, every area, attention items in order of urgency, nothing secret.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../helpers.js";

let c;
before(async () => {
  c = await startServer();
});
after(() => c.stop());

test("home: snapshot of every area + attention items sorted by urgency", async () => {
  await c.call("POST", "/api/tasks", { title: "Спешна проверка", priority: "high" });
  await c.call("PUT", "/api/trading/config", { halted: true });
  const r = await c.call("GET", "/api/home");
  assert.equal(r.status, 200);
  const d = r.body;
  for (const k of ["attention", "autopilot", "trading", "shop", "orders", "ads", "ai"]) assert.ok(k in d, k);
  assert.ok(d.attention.some((a) => /Търговията е спряна/.test(a.text) && a.href === "#/risk"));
  assert.ok(d.attention.some((a) => /спешни задачи/.test(a.text)));
  assert.ok(d.attention.some((a) => /backup/i.test(a.text)), "no backup yet → reminder");
  const rank = { alert: 0, warn: 1, info: 2 };
  assert.deepEqual(d.attention.map((a) => rank[a.level]), [...d.attention.map((a) => rank[a.level])].sort());
  assert.ok(!JSON.stringify(d).match(/shpat_|token|secret/i), "no credentials in the home payload");
});

test("home needs a session", async () => {
  const r = await fetch(`${c.base}/api/home`);
  assert.equal(r.status, 401);
});
