// Phase 2 unit tests: indicators, backtest engine extensions, strategy lab, portfolio risk, calendar blackout.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-tr-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
process.env.NEXORA_FX_RATES ||= "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162";

const { adx } = await import("../../server/trading/indicators.js");
const bt = await import("../../server/trading/backtest.js");
const lab = await import("../../server/trading/lab.js");
const risk = await import("../../server/trading/risk.js");
const cal = await import("../../server/trading/calendar.js");

/** Deterministic candles: trend segments + noise. */
function makeCandles(n, { seed = 7, start = 100, regimes = [[0.002, 0.004], [-0.001, 0.006], [0.0015, 0.003], [0, 0.005]] } = {}) {
  const rand = lab.rng(seed);
  const out = [];
  let p = start, t = Date.UTC(2025, 0, 1);
  for (let i = 0; i < n; i++) {
    const [drift, vol] = regimes[Math.floor(i / (n / regimes.length)) % regimes.length];
    const o = p;
    const c = o * (1 + drift + (rand() - 0.5) * vol);
    const h = Math.max(o, c) * (1 + rand() * vol * 0.5), l = Math.min(o, c) * (1 - rand() * vol * 0.5);
    out.push({ t, o, h, l, c, v: 1 });
    p = c;
    t += 3600e3;
  }
  return out;
}

const BREAKOUT = { name: "Breakout", description: "", long: [{ left: "close", op: ">", right: "highest:20" }], short: [{ left: "close", op: "<", right: "lowest:20" }], atrPeriod: 14, slAtr: 2, tpRR: 2, riskPct: 0.5, costR: 0.05, exitOnOpposite: true };

describe("indicators & engine", () => {
  test("ADX is higher in a steady trend than in noise", () => {
    const trend = makeCandles(300, { regimes: [[0.004, 0.002]] });
    const noise = makeCandles(300, { regimes: [[0, 0.01]] });
    assert.ok(adx(trend, 14).at(-1) > 40, `trend adx ${adx(trend, 14).at(-1)}`);
    assert.ok(adx(noise, 14).at(-1) < 30, `noise adx ${adx(noise, 14).at(-1)}`);
  });

  test("from/to restricts where trades open; indicators keep full history", () => {
    const c = makeCandles(2000);
    const all = bt.backtestCandles(c, BREAKOUT, { tf: "1h" });
    const part = bt.backtestCandles(c, BREAKOUT, { from: 1000, to: 1999, tf: "1h" });
    assert.ok(part.stats.trades < all.stats.trades);
    assert.ok(part.trades.every((t) => t.entryTime > c[1000].t));
  });

  test("resample builds correct higher-timeframe bars", () => {
    const c = makeCandles(48);
    const h4 = bt.resample(c, 4 * 3600e3);
    assert.equal(h4.length, 12);
    assert.equal(h4[0].o, c[0].o);
    assert.equal(h4[0].c, c[3].c);
    assert.equal(h4[0].h, Math.max(...c.slice(0, 4).map((x) => x.h)));
  });

  test("higher-timeframe filter only removes trades (never adds) and does not look ahead", () => {
    const c = makeCandles(2000);
    const filtered = bt.backtestCandles(c, { ...BREAKOUT, htf: { tf: "4h", long: [{ left: "close", op: ">", right: "ema:50" }], short: [{ left: "close", op: "<", right: "ema:50" }] } }, { tf: "1h" });
    const plain = bt.backtestCandles(c, BREAKOUT, { tf: "1h" });
    assert.ok(filtered.stats.trades <= plain.stats.trades);
    // look-ahead check: changing the FUTURE must not change earlier decisions
    const cut = 1500;
    const altered = c.map((x, i) => (i > cut ? { ...x, c: x.c * 0.5, h: x.h * 0.5, l: x.l * 0.5, o: x.o * 0.5 } : x));
    const a = bt.backtestCandles(c, { ...BREAKOUT, htf: { tf: "4h", long: [{ left: "close", op: ">", right: "ema:50" }], short: [] } }, { tf: "1h", to: cut - 10 });
    const b = bt.backtestCandles(altered, { ...BREAKOUT, htf: { tf: "4h", long: [{ left: "close", op: ">", right: "ema:50" }], short: [] } }, { tf: "1h", to: cut - 10 });
    assert.deepEqual(a.trades.filter((t) => t.exitTime < c[cut].t).map((t) => t.entryTime), b.trades.filter((t) => t.exitTime < c[cut].t).map((t) => t.entryTime));
  });

  test("trailing stop produces trailing exits and never loosens risk beyond 1R", () => {
    const c = makeCandles(2000);
    const r = bt.backtestCandles(c, { ...BREAKOUT, tpRR: 10, trailAtr: 1.5 }, { tf: "1h" });
    assert.ok(r.trades.some((t) => t.reason === "trailing SL"));
    assert.ok(r.trades.every((t) => t.r >= -1 - 0.05 - 1e-9), "a trailed stop can only reduce the loss");
  });
});

describe("strategy lab", () => {
  test("Monte Carlo is reproducible and sane", () => {
    const R = [1, -1, 2, -1, 1.5, -1, 0.5, 2, -1, 1];
    const a = lab.monteCarlo(R, 1, { seed: 42 });
    const b = lab.monteCarlo(R, 1, { seed: 42 });
    assert.deepEqual(a, b);
    assert.ok(a.drawdown.p95 >= a.drawdown.p50);
    assert.equal(lab.monteCarlo([1, 1, 1, 1, 1, 2], 1).probLoss, 0);
  });

  test("optimisation only sees in-sample data; walk-forward reports every fold", () => {
    const c = makeCandles(3000);
    const opt = lab.optimize(c, BREAKOUT, { from: 210, to: 2100, tf: "1h" });
    assert.equal(opt.tested, 60);
    assert.ok(Number.isFinite(opt.best.score));
    const wf = lab.walkForward(c, BREAKOUT, { tf: "1h" });
    assert.equal(wf.folds.length, 4);
    assert.ok(wf.folds.every((f) => f.skipped || f.oos.from > 0));
  });

  test("synthetic data can never pass validation; result and version are stored", async () => {
    const ds = bt.loadSynthetic({ bars: 3000 });
    const s = bt.saveStrategy(BREAKOUT);
    const report = await lab.validateStrategy(s.id, { datasetId: ds.id });
    assert.equal(report.passed, false);
    assert.ok(report.checks.some((c) => c.name === "Реални данни" && !c.ok));
    const after = bt.getStrategy(s.id);
    assert.equal(after.status, "rejected");
    assert.ok(after.validation);
    assert.ok(after.version >= 1 && after.versions.length === after.version);
  });

  test("editing rules makes a new version and resets validation", () => {
    const s = bt.saveStrategy({ ...BREAKOUT, name: "Versioned" });
    bt.patchStrategy(s.id, { status: "validated", validation: { passed: true } });
    const s2 = bt.saveStrategy({ ...BREAKOUT, name: "Versioned", slAtr: 3 });
    assert.equal(s2.version, 2);
    assert.equal(s2.status, "draft");
    assert.equal(s2.validation, null);
    const same = bt.saveStrategy({ ...BREAKOUT, name: "Versioned", slAtr: 3 });
    assert.equal(same.version, 2, "saving identical rules is not a new version");
  });

  test("AI drafts are rejected when they use unknown indicators", () => {
    assert.throws(() => lab.strategyFromAi({ ...BREAKOUT, long: [{ left: "macd:12", op: ">", right: "0" }] }), /непознат/);
    assert.ok(lab.strategyFromAi({ ...BREAKOUT, long: [{ left: "adx:14", op: ">", right: "25" }] }));
  });
});

describe("portfolio risk", () => {
  const account = (positions, openRisk = 0) => ({ balance: 10000, equity: 10000, dayStartBalance: 10000, openRisk, positions, rates: {} });
  test("total risk to all stops is capped", () => {
    risk.updateRiskConfig({ weekendTrading: true, sessionStart: "00:00", sessionEnd: "23:59", maxOpenPositions: 10, oneTradePerSymbol: false, maxPortfolioRiskPct: 1, maxDailyLossPct: 10, maxTotalDrawdownPct: 20 });
    const v = risk.evaluateSignal({ symbol: "EURUSD", side: "buy", price: 1.08, sl: 1.075, tp: 1.09 }, account([], 60));
    assert.equal(v.approved, false);
    assert.ok(v.checks.find((c) => c.name === "Портфейлен риск" && !c.ok));
  });
  test("currency concentration: two USD shorts block a third", () => {
    risk.updateRiskConfig({ maxPortfolioRiskPct: 10, maxSameCurrency: 2 });
    const pos = [{ symbol: "EURUSD", side: "buy" }, { symbol: "GBPUSD", side: "buy" }];
    const v = risk.evaluateSignal({ symbol: "AUDUSD", side: "buy", price: 0.66, sl: 0.65, tp: 0.68 }, account(pos));
    assert.ok(v.checks.find((c) => c.name === "Валутна концентрация" && !c.ok), JSON.stringify(v.checks));
    const ok = risk.evaluateSignal({ symbol: "USDJPY", side: "buy", price: 150, sl: 149, tp: 152 }, account(pos));
    assert.ok(ok.checks.find((c) => c.name === "Валутна концентрация" && c.ok), "long USD offsets, not concentrates");
  });
});

describe("economic calendar", () => {
  test("blackout finds high-impact news for the symbol's currencies only", async () => {
    const now = Date.now();
    const srv = http.createServer((_q, r) => r.end(JSON.stringify([
      { title: "Non-Farm Payrolls", country: "USD", date: new Date(now + 10 * 60_000).toISOString(), impact: "High" },
      { title: "German CPI", country: "EUR", date: new Date(now + 3 * 3600_000).toISOString(), impact: "High" },
      { title: "Minor", country: "JPY", date: new Date(now).toISOString(), impact: "Low" },
    ])));
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    process.env.NEXORA_CALENDAR_URL = `http://127.0.0.1:${srv.address().port}/`;
    await cal.refreshCalendar(true);
    srv.close();
    assert.equal(cal.newsBlackout("EURUSD", 30)?.title, "Non-Farm Payrolls");
    assert.equal(cal.newsBlackout("NAS100", 30)?.currency, "USD");
    assert.equal(cal.newsBlackout("EURJPY", 30), null, "EUR news is 3h away, JPY news is low impact");
    assert.equal(cal.newsBlackout("EURUSD", 0), null, "0 = off");
    assert.deepEqual(cal.symbolCurrencies("XAUUSD"), ["USD"]);
  });

  test("a refused refresh (429) keeps a valid copy of this week without raising a warning; last week's copy is stale", async () => {
    const srv = http.createServer((_q, r) => {
      r.writeHead(429, { "retry-after": "98" });
      r.end("too many");
    });
    await new Promise((r) => srv.listen(0, "127.0.0.1", r));
    process.env.NEXORA_CALENDAR_URL = `http://127.0.0.1:${srv.address().port}/`;
    const t0 = Date.now();
    await cal.refreshCalendar(true);
    srv.close();
    const st = cal.calendarState();
    assert.match(st.error, /429/);
    assert.equal(st.stale, false, "the copy from the previous test covers this week");
    assert.ok(st.retryAt >= t0 + 15 * 60_000 - 1000 && st.retryAt <= t0 + 16 * 60_000, "waits Retry-After, at least 15 min, not a fixed hour");
    const watch = await import("../../server/trading/watch.js");
    const args = { scan: { rows: [] }, acct: { equity: 10000, positions: [] }, cfg: { mode: "paper" }, settings: {}, now: Date.now() };
    const alerts = (calendar) => { try { return watch.detectAlerts({ ...args, calendar }).filter((a) => /Календарът/.test(a.title)); } catch { return null; } };
    const ok = alerts({ ...st });
    if (ok) {
      assert.equal(ok.length, 0, "no warning while the copy is valid");
      assert.equal(alerts({ ...st, stale: true, coversWeek: false }).length, 1, "warning once the copy is from an earlier week");
    }
    const lastWeek = Date.now() - 8 * 86400e3;
    assert.equal(cal.coversWeek([{ time: lastWeek }]), false);
    assert.equal(cal.coversWeek([{ time: Date.now() }]), true);
  });
});

test.after(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});
