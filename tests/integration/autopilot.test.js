// Autopilot end to end: modes, approvals, budgets, idempotent supplier orders, trading gate, emergency stop.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startServer, startCommerceMock, seedLinkedProduct, until, sleep } from "../helpers.js";

let c, mock, storeId;
before(async () => {
  mock = await startCommerceMock();
  c = await startServer({ env: { NEXORA_SHOPIFY_MOCK: mock.url, NEXORA_CJ_MOCK: mock.url } });
  storeId = (await c.call("POST", "/api/commerce/stores", { domain: "nexora-test.myshopify.com", mode: "token", token: "shpat_test" })).body.id;
  await c.call("POST", "/api/commerce/suppliers/cj", { apiKey: "CJ-KEY-1234567890" });
  await seedLinkedProduct(c, storeId);
  await c.call("POST", `/api/commerce/stores/${storeId}/sync`);
  await c.call("PUT", "/api/trading/config", { weekendTrading: true });
});
after(async () => {
  await c.stop();
  mock.close();
});

const runScan = () => c.call("POST", "/api/autopilot/schedules/sys:fulfillment/run", {});
const state = async () => (await c.call("GET", "/api/autopilot")).body;

describe("fulfillment engine", () => {
  test("disabled by default → the scan does nothing", async () => {
    await runScan();
    await sleep(1500);
    assert.equal(mock.seen.cjOrders.length, 0);
  });

  test("assisted → approval request with margin details, no supplier order yet", async () => {
    await c.call("PUT", "/api/autopilot", { globalMode: "autonomous", engines: { fulfillment: { enabled: true, mode: "assisted" } } });
    await runScan();
    const a = await until(async () => (await state()).approvals.pending.find((x) => x.action === "cj.create_order"));
    assert.equal(a.details.order, "#1001");
    assert.equal(a.amount, 10.1);
    assert.ok(a.details.marginPct > 60);
    assert.equal(mock.seen.cjOrders.length, 0);
    await runScan();
    await sleep(1200);
    assert.equal((await state()).approvals.pending.filter((x) => x.action === "cj.create_order").length, 1, "a second scan must not duplicate the request");
  });

  test("approve → exactly one unpaid CJ order, budget committed", async () => {
    const a = (await state()).approvals.pending.find((x) => x.action === "cj.create_order");
    // approve and click "send to CJ" at the same time: still one supplier order
    const [r1, r2] = await Promise.all([c.call("POST", `/api/autopilot/approvals/${a.id}`, { approve: true }), c.call("POST", `/api/commerce/orders/${storeId}/${encodeURIComponent("gid://shopify/Order/1001")}/fulfil`, { confirm: "#1001" })]);
    assert.equal(r1.status, 200);
    await until(() => mock.seen.cjOrders.length >= 1);
    await sleep(1500);
    assert.equal(mock.seen.cjOrders.length, 1, `duplicate supplier order! second request: ${JSON.stringify(r2.body)}`);
    assert.equal(mock.seen.cjOrders[0].payType, 3);
    const s = await state();
    assert.equal(s.budgets.find((b) => b.id === "supplier_orders").usage.day, 10.1);
  });

  test("autonomous within limits → ordered without asking; over the cost limit → asks", async () => {
    mock.state.orders.push(mock.order(1002, "#1002"));
    await c.call("POST", `/api/commerce/stores/${storeId}/sync`);
    await c.call("PUT", "/api/autopilot", { engines: { fulfillment: { mode: "autonomous" } } });
    await runScan();
    await until(() => mock.seen.cjOrders.some((o) => o.orderNumber.startsWith("#1002-")));
    mock.state.orders.push(mock.order(1003, "#1003"));
    await c.call("POST", `/api/commerce/stores/${storeId}/sync`);
    await c.call("PUT", "/api/autopilot", { limits: { fulfillment: { maxOrderCost: 5 } } });
    await runScan();
    const a = await until(async () => (await state()).approvals.pending.find((x) => x.details.order === "#1003"));
    assert.match(a.details.reason, /лимит/);
    assert.ok(!mock.seen.cjOrders.some((o) => o.orderNumber.startsWith("#1003-")));
  });

  test("unpaid orders are never sent", async () => {
    mock.state.orders.push(mock.order(1004, "#1004", { paid: false }));
    await c.call("POST", `/api/commerce/stores/${storeId}/sync`);
    await c.call("PUT", "/api/autopilot", { limits: { fulfillment: { maxOrderCost: 60 } } });
    await runScan();
    await sleep(1500);
    assert.ok(!mock.seen.cjOrders.some((o) => o.orderNumber.startsWith("#1004-")));
    assert.ok(!(await state()).approvals.pending.some((x) => x.details.order === "#1004"));
  });
});

describe("trading gate", () => {
  const signal = { symbol: "EURUSD", action: "buy", price: 1.08, sl: 1.075, tp: 1.09 };
  test("assisted → webhook signal waits for approval; approve → executed (paper)", async () => {
    const secret = (await c.call("GET", "/api/trading")).body.config.webhookSecret;
    await c.call("PUT", "/api/autopilot", { engines: { trading: { enabled: true, mode: "assisted" } } });
    const w = await c.call("POST", "/api/webhook/tradingview", { secret, ...signal }, { csrf: false });
    assert.equal(w.body.status, "awaiting");
    const a = await until(async () => (await state()).approvals.pending.find((x) => x.action === "trading.execute_signal"));
    assert.ok(a.expires_at - a.created_at <= 3 * 60_000 + 1000, "signals expire within minutes");
    await c.call("POST", `/api/autopilot/approvals/${a.id}`, { approve: true });
    await until(async () => (await c.call("GET", "/api/trading")).body.account.positions.length === 1);
  });

  test("manual → only an alert; your own manual order still executes", async () => {
    const secret = (await c.call("GET", "/api/trading")).body.config.webhookSecret;
    await c.call("PUT", "/api/autopilot", { engines: { trading: { mode: "manual" } } });
    const w = await c.call("POST", "/api/webhook/tradingview", { secret, symbol: "XAUUSD", action: "buy", price: 2400, sl: 2390, tp: 2420 }, { csrf: false });
    assert.equal(w.body.status, "alerted");
    const m = await c.call("POST", "/api/trading/signal", { symbol: "XAUUSD", action: "buy", price: 2400, sl: 2390, tp: 2420 });
    assert.equal(m.body.status, "executed");
  });
});

describe("emergency stop", () => {
  test("halts trading, blocks automation, survives in the log; resume keeps trading halted", async () => {
    await c.call("PUT", "/api/autopilot", { engines: { trading: { mode: "autonomous" } } });
    const r = await c.call("POST", "/api/autopilot/emergency", { reason: "тест" });
    assert.equal(r.status, 200);
    let s = await state();
    assert.equal(s.policy.emergency.active, true);
    assert.ok(s.engines.every((e) => e.effective === "manual"));
    assert.equal((await c.call("GET", "/api/trading")).body.config.halted, true);
    const secret = (await c.call("GET", "/api/trading")).body.config.webhookSecret;
    const w = await c.call("POST", "/api/webhook/tradingview", { secret, symbol: "GBPUSD", action: "buy", price: 1.27, sl: 1.26, tp: 1.29 }, { csrf: false });
    assert.equal(w.body.status, "rejected");
    const pending = s.approvals.pending[0];
    if (pending) assert.equal((await c.call("POST", `/api/autopilot/approvals/${pending.id}`, { approve: true })).status, 400);
    await c.call("POST", "/api/autopilot/resume", {});
    s = await state();
    assert.equal(s.policy.emergency.active, false);
    assert.equal((await c.call("GET", "/api/trading")).body.config.halted, true, "trading stays halted until you switch it on");
    assert.ok(s.log.some((l) => l.action === "emergency" && l.status === "stop"));
  });
});
