// Regression tests for the 1.2.1 stability pass. Each test failed before its fix.
import { test, describe, before } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-st-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
process.env.NEXORA_FX_RATES ||= "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162";
fs.writeFileSync(path.join(dir, "strategies.json"), '{"items":[{"name":"half a fi');

const bt = await import("../../server/trading/backtest.js");
const { rsi } = await import("../../packages/backtest/index.js");
const risk = await import("../../server/trading/risk.js");
const mt5 = await import("../../server/trading/mt5.js");
const engine = await import("../../server/trading/engine.js");
const { resetQuotes } = await import("../../server/trading/data-quality.js");
const { db } = await import("../../server/core/db.js");
const auto = await import("../../server/automation/engine.js");
const policy = await import("../../server/core/policy.js");
const saas = await import("../../server/saas/manager.js");
const hub = await import("../../server/business/hub.js");
const stripe = await import("../../server/saas/stripe.js");

const H = 3600e3;
const ALWAYS = { name: "Always long", long: [{ left: "close", op: ">", right: "0" }], short: [], atrPeriod: 2, slAtr: 1, tpRR: 5, riskPct: 1, costR: 0, exitOnOpposite: false };
const flat = (n, t0 = Date.UTC(2025, 0, 6)) => Array.from({ length: n }, (_, i) => ({ t: t0 + i * H, o: 100, h: 101, l: 99, c: 100, v: 1 }));

describe("backtest", () => {
  test("a gap through the stop fills at the open, not at the stop", () => {
    const c = flat(8);
    c[5] = { ...c[5], o: 90, h: 91, l: 89, c: 90 };
    const t = bt.backtestCandles(c, ALWAYS).trades[0];
    assert.equal(t.exit, 90);
    assert.ok(t.r < -1, `the loss is larger than 1R (${t.r})`);
  });
  test("the last candle can still hit the stop", () => {
    const c = flat(6);
    c[5] = { ...c[5], l: 90 };
    const t = bt.backtestCandles(c, ALWAYS).trades.at(-1);
    assert.equal(t.reason, "SL");
    assert.equal(t.exit, 98);
  });
  test("weekly bars start on Monday", () => {
    const w = bt.resample(flat(24 * 14), 7 * 24 * H);
    assert.deepEqual(w.map((x) => new Date(x.t).getUTCDay()), [1, 1]);
  });
  test("RSI of a market that does not move is neutral", () => assert.equal(rsi(new Array(30).fill(5), 14).at(-1), 50));
});

describe("CSV import", () => {
  const iso = (t) => new Date(t).toISOString();
  test("MetaTrader 5 export: date and time in two columns, read as UTC, timeframe recognised", () => {
    const rows = flat(60).map((c) => `${iso(c.t).slice(0, 10).replaceAll("-", ".")}\t${iso(c.t).slice(11, 19)}\t100\t101\t99\t100\t7\t0\t1`);
    const meta = bt.loadCsv({ name: "EURUSD_H1", csv: ["<DATE>\t<TIME>\t<OPEN>\t<HIGH>\t<LOW>\t<CLOSE>\t<TICKVOL>\t<VOL>\t<SPREAD>", ...rows].join("\n") });
    const d = bt.getDataset(meta.id);
    assert.equal(d.candles[1].t, Date.UTC(2025, 0, 6, 1));
    assert.equal(bt.datasetTf(d), "1h");
  });
  test("semicolons with decimal commas; broken and repeated rows are dropped", () => {
    const rows = flat(60).map((c) => `${iso(c.t)};1,10;1,12;1,09;1,11`);
    const meta = bt.loadCsv({ name: "X", csv: ["time;open;high;low;close", ...rows, rows[0], `${iso(Date.UTC(2026, 0, 1))};1,1;1,0;1,2;1,1`].join("\n") });
    assert.equal(meta.bars, 60);
    assert.equal(bt.getDataset(meta.id).candles[0].h, 1.12);
  });
});

describe("trading engine", () => {
  const sym = (nx, bid) => ({ nx, broker: nx, bid, ask: bid + 0.00002, digits: 5, tickSize: 0.00001, tickValueLoss: 1, volumeMin: 0.01, volumeMax: 100, volumeStep: 0.01 });
  const account = { login: 7001, server: "Demo", currency: "USD", balance: 10000, equity: 10000, tradeMode: "demo", tradeAllowed: true };
  const poll = (extra = {}) => mt5.handlePoll({ token: mt5.getBridgeToken(), version: "1.1.0", account, positions: [], symbols: [sym("EURUSD", 1.08), sym("GBPUSD", 1.27), sym("AUDUSD", 0.65)], deals: [], ...extra });
  const buy = (symbol, price, more = {}) => engine.handleSignal({ symbol, action: "buy", price, sl: +(price - 0.005).toFixed(5), tp: +(price + 0.01).toFixed(5), ...more }, "manual");
  const cmds = (text) => text.split("\n").filter((l) => l.startsWith("CMD|")).map((l) => l.split("|"));
  const pos = (ticket, nx, over = {}) => ({ ticket, id: ticket, nx, symbol: nx, type: "buy", volume: 0.1, open: 1.08, price: 1.08, sl: 1.075, tp: 0, profit: 0, magic: mt5.MAGIC, time: Math.floor(Date.now() / 1000), ...over });

  before(() => risk.updateRiskConfig({ weekendTrading: true, sessionStart: "00:00", sessionEnd: "23:59", newsBlackoutMin: 0, maxOpenPositions: 3, allowedSymbols: ["EURUSD", "GBPUSD", "AUDUSD"] }));

  test("two signals waiting for the AI review at the same time cannot both pass the one-position rule", async () => {
    risk.updateRiskConfig({ mode: "paper", aiReview: true });
    engine.setSignalReviewer(async () => (await new Promise((r) => setTimeout(r, 20)), { verdict: "approve", confidence: 1, reasoning: "ok" }));
    const r = await Promise.all([buy("EURUSD", 1.08), buy("EURUSD", 1.08)]);
    assert.deepEqual(r.map((x) => x.status).sort(), ["executed", "rejected"]);
  });
  test("the kill switch pressed during the AI review stops the order", async () => {
    const p = buy("GBPUSD", 1.27);
    risk.updateRiskConfig({ halted: true });
    assert.equal((await p).status, "rejected");
    risk.updateRiskConfig({ halted: false, aiReview: false });
  });

  test("MT5: orders on their way count as open positions", async () => {
    risk.updateRiskConfig({ mode: "mt5demo" });
    poll();
    mt5.pinCurrentAccount();
    poll();
    assert.equal((await buy("EURUSD", 1.08)).status, "queued");
    const again = await buy("EURUSD", 1.08);
    assert.equal(again.status, "rejected");
    assert.match(again.note, /Една позиция на символ/);
  });
  test("MT5: the kill switch also stops an order that is already queued", () => {
    risk.updateRiskConfig({ halted: true });
    assert.equal(cmds(poll().text).filter((c) => c[2] === "open").length, 0);
    risk.updateRiskConfig({ halted: false });
  });
  test("MT5: the quote age limit from the settings is used", async () => {
    risk.updateRiskConfig({ dataGuard: { quoteStaleSec: 10 } });
    resetQuotes();
    const real = Date.now;
    const monday = Date.UTC(2027, 0, 4, 12);
    try {
      Date.now = () => monday;
      poll();
      Date.now = () => monday + 30e3;
      poll();
      const r = await buy("AUDUSD", 0.65);
      assert.match(r.note, /котировката не се е променяла/);
    } finally {
      Date.now = real;
      risk.updateRiskConfig({ dataGuard: { quoteStaleSec: 120 } });
      resetQuotes();
      poll();
    }
  });
  test("MT5: a strategy's exit closes only its own position", async () => {
    await buy("EURUSD", 1.08, { strategy: "A" });
    const open = cmds(poll().text).find((c) => c[2] === "open");
    mt5.handleResult({ token: mt5.getBridgeToken(), id: open[1], ok: true, price: 1.08, volume: 0.1, positionId: 11 });
    poll({ positions: [pos(11, "EURUSD")] });
    assert.equal((await engine.handleSignal({ symbol: "EURUSD", action: "close", price: 1.08, strategy: "B" }, "strategy")).status, "ignored");
    assert.equal(cmds(poll({ positions: [pos(11, "EURUSD")] }).text).length, 0);
    assert.equal((await engine.handleSignal({ symbol: "EURUSD", action: "close", price: 1.08, strategy: "A" }, "strategy")).status, "queued");
    const c = cmds(poll({ positions: [pos(11, "EURUSD")] }).text);
    assert.deepEqual([c[0][2], c[0][9]], ["close_ticket", "11"]);
  });
  test("MT5: a partial close keeps the strategy; broker time becomes real time; a paper reset keeps the MT5 journal", () => {
    const real = Date.now;
    const now = Date.UTC(2027, 0, 5, 12);
    try {
      Date.now = () => now; // a weekday: the broker's offset is learned only while the market is live
      const broker = now / 1000 + 2 * 3600; // UTC+2
      const deal = (ticket) => ({ ticket, positionId: 11, nx: "EURUSD", type: "sell", volume: 0.05, price: 1.081, profit: 5, commission: 0, swap: 0, time: broker, magic: mt5.MAGIC, reason: 3 });
      const RealDate = globalThis.Date;
      globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : [now])); } static now() { return now; } };
      try {
        poll({ time: broker, positions: [pos(11, "EURUSD", { volume: 0.05 })], deals: [deal(1)] });
        poll({ time: broker, deals: [deal(1), deal(2)] });
      } finally {
        globalThis.Date = RealDate;
      }
    } finally {
      Date.now = real;
    }
    const trades = engine.tradingState().trades;
    assert.deepEqual(trades.map((t) => t.strategy), ["A", "A"]);
    assert.equal(trades[0].closedAt, now);
    engine.resetPaperAccount();
    assert.equal(engine.tradingState().trades.length, 2);
  });
});

describe("SaaS", () => {
  let product, plan, biz;
  before(() => {
    biz = hub.createBusiness({ name: "Тест SaaS", type: "saas" });
    product = saas.createProduct({ name: "Продукт", businessId: biz.id });
    plan = saas.createPlan(product.id, { name: "Месечен", priceEur: 30 });
  });
  const subscribe = (more = {}) => saas.createSubscription({ productId: product.id, planId: plan.id, customer: "Клиент", ...more });
  const day = (t) => new Date(t).toLocaleDateString("sv-SE");

  test("a month after 31 January is 28 February", () => {
    assert.equal(day(subscribe({ startsAt: new Date(2027, 0, 31, 12).getTime() }).current_period_end), "2027-02-28");
  });
  test("the first payment covers the first period; the next one adds a period", () => {
    const at = new Date(2027, 2, 10, 12).getTime();
    const s = subscribe({ startsAt: at });
    saas.recordPayment(s.id, { amountEur: 30, at: at + 1000 });
    assert.equal(day(saas.getSubscription(s.id).current_period_end), "2027-04-10");
    saas.recordPayment(s.id, { amountEur: 30, at: new Date(2027, 3, 9, 12).getTime() });
    assert.equal(day(saas.getSubscription(s.id).current_period_end), "2027-05-10");
  });
  test("a refund lowers the real result of the business", () => {
    const s = subscribe();
    const before = hub.businessFinance(biz.id).actual.net;
    saas.recordPayment(s.id, { amountEur: 30 });
    saas.recordPayment(s.id, { amountEur: 30, status: "refunded" });
    assert.equal(hub.businessFinance(biz.id).actual.net, before);
  });
  test("a refused change leaves the subscription as it was", () => {
    const other = saas.createPlan(product.id, { name: "Скъп", priceEur: 99 });
    const s = subscribe();
    assert.throws(() => saas.updateSubscription(s.id, { planId: other.id, status: "nonsense" }));
    assert.equal(saas.getSubscription(s.id).plan_id, plan.id);
  });
  test("an invoice that arrives before the checkout confirmation is sent back for a retry", () => {
    db.prepare("INSERT INTO saas_checkouts (id, session_id, plan_id, status, created_at) VALUES ('chk1', 'cs_1', ?, 'open', ?)").run(plan.id, Date.now());
    const ev = (checkout) => ({ type: "invoice.paid", data: { object: { id: "in_1", subscription: "sub_x", currency: "eur", amount_paid: 3000, subscription_details: { metadata: { nexora_checkout: checkout } } } } });
    assert.throws(() => stripe.applyStripeEvent(ev("chk1")), (e) => e.status === 409);
    assert.ok(stripe.applyStripeEvent(ev("other")).ignored);
  });
});

describe("automations", () => {
  const flow = (steps) => {
    const { workflow } = auto.saveWorkflow({ name: "Тест", definition: { trigger: { type: "manual" }, steps } });
    return auto.setWorkflowStatus(workflow.id, "active");
  };
  test("a large step output does not fail the step", async () => {
    const w = flow([{ id: "s1", type: "memory", config: { title: "Тест", text: "{{input.text}}" } }]);
    const r = auto.startRun(w.id, { input: { text: "а\"".repeat(3000) }, dry: true });
    await auto.executeRun(r.id);
    const done = auto.getRun(r.id);
    assert.equal(done.status, "done", done.error);
    assert.equal(done.steps[0].output.truncated, true);
  });
  test("an input over the size limit still starts the run", () => {
    const w = flow([{ id: "s1", type: "transform", config: { set: { a: "1" } } }]);
    assert.equal(auto.startRun(w.id, { input: { text: "x".repeat(30000) } }).ctx.input.truncated, true);
  });
  test("a run cancelled while a step works stays cancelled", async () => {
    const w = flow([{ id: "s1", type: "task", config: { title: "Тест", dept: "assistant" } }, { id: "s2", type: "agent", config: { agentId: "няма", task: "нещо" } }]);
    const r = auto.startRun(w.id);
    const p = auto.executeRun(r.id); // stops at the first await, inside step 2
    auto.cancelRun(r.id);
    await p;
    assert.equal(auto.getRun(r.id).status, "cancelled");
  });
});

test("an approval nobody answered in time can be asked again; a rejected one cannot", async () => {
  policy.registerAction("test.act", { engine: "commerce", title: () => "Тест", external: true, run: async () => ({}) });
  const ask = () => policy.requestAction("test.act", {}, { idemKey: "order-1" });
  const a = await ask();
  assert.equal((await ask()).approvalId, a.approvalId, "still waiting → the same request");
  db.prepare("UPDATE approvals SET expires_at = 1 WHERE id = ?").run(a.approvalId);
  policy.expireApprovals();
  const b = await ask();
  assert.notEqual(b.approvalId, a.approvalId);
  policy.decideApproval(b.approvalId, false);
  assert.equal((await ask()).approvalId, b.approvalId);
});

test("a damaged data file is kept instead of being overwritten", () => {
  bt.saveStrategy({ ...ALWAYS });
  const copies = fs.readdirSync(dir).filter((f) => f.startsWith("strategies.json.unreadable-"));
  assert.equal(copies.length, 1);
  assert.match(fs.readFileSync(path.join(dir, copies[0]), "utf8"), /half a fi/);
});
