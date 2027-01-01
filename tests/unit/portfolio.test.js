// Market Data Quality Guard, Strategy Health Monitor, correlations and risk allocation, Discovery stress helpers,
// product evidence (unknown stays unknown).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-pf-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
process.env.NEXORA_FX_RATES ||= "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162";

const dq = await import("../../server/trading/data-quality.js");
const pf = await import("../../server/trading/portfolio.js");
const disc = await import("../../server/trading/discovery.js");
const products = await import("../../server/commerce/products.js");
const { productEvidence } = await import("../../server/commerce/intel.js");

const H = 3600e3;
const series = (n, { start = Date.UTC(2026, 10, 2), step = H } = {}) => Array.from({ length: n }, (_, i) => ({ t: start + i * step, o: 100 + i * 0.01, h: 100.2 + i * 0.01, l: 99.8 + i * 0.01, c: 100.05 + i * 0.01, v: 1 }));

describe("Market Data Quality Guard", () => {
  test("clean 24/7 series passes; invalid bars are dropped; duplicates and order fixed", () => {
    const raw = series(200);
    const now = raw.at(-1).t + H + 60e3;
    assert.equal(dq.checkCandles(raw, "1h", H, { source: "binance", now }).report.severe, false);
    const bad = [...raw];
    bad[10] = { ...bad[10], h: 90 }; // high below the close
    bad[20] = { ...bad[20], c: NaN };
    bad[30] = { ...bad[30], l: -1 };
    bad.push({ ...raw[50] }); // duplicate
    bad.reverse();
    const { candles, report } = dq.checkCandles(bad, "1h", H, { source: "binance", now });
    assert.equal(report.invalid, 3);
    assert.equal(report.duplicates, 1);
    assert.equal(candles.length, 197);
    assert.ok(candles.every((c, i) => i === 0 || c.t > candles[i - 1].t));
    assert.equal(report.severe, true, "3 invalid of 201 = 1.5 % → not for live decisions");
  });

  test("a stale last bar blocks live use on a 24/7 market, not on an FX weekend", () => {
    const raw = series(200);
    const late = raw.at(-1).t + 6 * H;
    assert.equal(dq.checkCandles(raw, "1h", H, { source: "binance", now: late }).report.stale, true);
    const saturday = Date.UTC(2026, 10, 28, 12);
    const fx = series(200, { start: saturday - 220 * H });
    assert.equal(dq.checkCandles(fx.filter((c) => c.t < Date.UTC(2026, 10, 27, 21)), "1h", H, { source: "mt5", now: saturday }).report.stale, false);
  });

  test("missing data on crypto is a gap; the FX weekend is not", () => {
    const raw = series(300);
    const holed = raw.filter((_, i) => i < 100 || i > 120);
    const r = dq.checkCandles(holed, "1h", H, { source: "binance", now: raw.at(-1).t + H }).report;
    assert.equal(r.gaps, 1);
    assert.equal(r.missingBars, 21);
    const fx = series(24 * 10, { start: Date.UTC(2026, 10, 2) }).filter((c) => ![0, 6].includes(new Date(c.t).getUTCDay()));
    assert.equal(dq.checkCandles(fx, "1h", H, { source: "mt5", now: fx.at(-1).t + H }).report.gaps, 0);
  });

  test("quotes: frozen, crossed, blown-out spread, far-off price", () => {
    dq.resetQuotes();
    const t0 = Date.UTC(2026, 10, 25, 10); // Wednesday
    for (let i = 0; i < 40; i++) dq.observeQuote("EURUSD", 1.1 + i * 1e-5, 1.10002 + i * 1e-5, t0 + i * 1000);
    assert.equal(dq.quoteCheck("EURUSD", 1.1004, {}, t0 + 41e3).ok, true);
    assert.match(dq.quoteCheck("EURUSD", 1.1004, { staleSec: 120 }, t0 + 400e3).detail, /не се е променяла/);
    assert.match(dq.quoteCheck("EURUSD", 1.13, {}, t0 + 41e3).detail, /от цената при брокера/);
    dq.observeQuote("EURUSD", 1.1, 1.1012, t0 + 42e3); // 12 pips instead of 0.2
    assert.match(dq.quoteCheck("EURUSD", 1.1006, {}, t0 + 43e3).detail, /спредът/);
    assert.match(dq.quoteCheck("GBPUSD", 1.3, {}, t0).detail, /няма котировка/);
  });
});

describe("Strategy Health Monitor & allocation", () => {
  const strat = (o = {}) => ({ id: "s1", name: "S1", riskPct: 0.5, deployment: { startedAt: 0, symbols: ["EURUSD"], tf: "1h" }, validation: { outOfSample: { expectancyR: 0.3 }, monteCarlo: { drawdown: { p95: 4 } } }, long: [], short: [], ...o });
  const trades = (rs, name = "S1") => rs.map((r, i) => ({ strategy: name, r, pnl: r * 50, closedAt: Date.UTC(2026, 9, 1) + i * 86400e3, symbol: "EURUSD" }));

  test("a strategy delivering what it promised is healthy", () => {
    const h = pf.strategyHealth(strat(), trades([1, -1, 1.5, -1, 1, 0.5, -1, 1.2, 1, -1, 1, 0.8, -1, 1, 1, -1]));
    assert.equal(h.status, "healthy", JSON.stringify(h));
  });

  test("loss streak, drawdown beyond Monte Carlo, or results far under the expectation → degraded", () => {
    assert.equal(pf.strategyHealth(strat(), trades([1, ...Array(8).fill(-1)])).status, "degraded");
    const dd = pf.strategyHealth(strat(), trades([1, -1, -1, 0.5, -1, -1, -1, 0.5, -1, -1, -1, -1, 0.2, -1, -1]));
    assert.equal(dd.status, "degraded");
    assert.ok(dd.reasons.some((r) => /Monte Carlo/.test(r)), dd.reasons.join());
    const weak = pf.strategyHealth(strat({ validation: { outOfSample: { expectancyR: 0.8 }, monteCarlo: { drawdown: { p95: 50 } } } }), trades(Array.from({ length: 30 }, (_, i) => (i % 2 ? -0.6 : 0.4))));
    assert.equal(weak.status, "degraded", JSON.stringify(weak));
    assert.equal(pf.strategyHealth(strat(), trades([-1, 1])).status, "new");
  });

  test("correlation from daily R; overlap when there is no history", () => {
    const a = {}, b = {}, c = {};
    for (let i = 0; i < 12; i++) {
      const v = Math.sin(i);
      a[`d${i}`] = v;
      b[`d${i}`] = v * 2;
      c[`d${i}`] = -v;
    }
    assert.equal(pf.correlation(a, b), 1);
    assert.equal(pf.correlation(a, c), -1);
    assert.equal(pf.correlation({ x: 1 }, { x: 1 }), null);
    assert.equal(pf.overlap(["EURUSD"], ["EURUSD"]), 1);
    assert.equal(pf.overlap(["EURUSD"], ["EURGBP"]), 0.5);
    assert.equal(pf.overlap(["EURGBP"], ["AUDJPY"]), 0);
  });

  test("allocation never scales a position above 1 and shrinks correlated / unhealthy ones", () => {
    const item = (id, status, corr = {}, o = {}) => ({ id, paused: false, health: { status }, fit: { score: 1 }, corr, ...o });
    const solo = pf.allocate([item("a", "healthy"), item("b", "healthy")]);
    assert.deepEqual(solo.map((x) => x.scale), [1, 1]);
    const corr = pf.allocate([item("a", "healthy", { b: 1 }), item("b", "healthy", { a: 1 })]);
    assert.deepEqual(corr.map((x) => x.scale), [0.5, 0.5]);
    const mixed = pf.allocate([item("a", "healthy"), item("b", "watch"), item("c", "degraded"), item("d", "healthy", {}, { fit: { score: 0.3 } })]);
    assert.deepEqual(mixed.map((x) => x.scale), [1, 0.5, 0, 0.5]);
    assert.ok(mixed.every((x) => x.scale <= 1 && x.scale >= 0));
    assert.ok(mixed.reduce((a, x) => a + x.share, 0) <= 100);
  });

  test("family detection for the regime fit", () => {
    assert.equal(pf.familyOf({ long: [{ left: "close", op: ">", right: "highest:20" }], short: [] }), "breakout");
    assert.equal(pf.familyOf({ long: [{ left: "ema:12", op: "crosses_above", right: "ema:50" }], short: [] }), "trend");
    assert.equal(pf.familyOf({ family: "meanrev" }), "meanrev");
  });
});

describe("Discovery robustness helpers", () => {
  test("stressed costs only grow; stability splits the holdout in three", () => {
    assert.equal(disc.stressed({ costR: 0.05 }, 3).costR, 0.15);
    assert.equal(disc.stressed({ costR: 0.02 }, 2).costR, 0.12, "at least +0.1R");
    const tr = [{ entryTime: 0, r: 1 }, { entryTime: 40, r: -1 }, { entryTime: 80, r: 2 }, { entryTime: 95, r: 1 }];
    const s = disc.stability(tr, 0, 100);
    assert.deepEqual(s.sums, [1, -1, 3]);
    assert.equal(s.positive, 2);
  });
});

describe("Product evidence", () => {
  test("unknown inputs stay unknown: lower coverage, no verdict, no fake average", () => {
    const r = products.scoreProduct({ name: "X", supplierCost: 5, shippingCost: 2, sellPrice: 29.99, adCostPerSale: 7, shippingDays: 8 });
    assert.equal(r.subscores.demand, null);
    assert.equal(r.verdict, "unknown");
    assert.equal(r.coverage, 40);
    const full = products.scoreProduct({ name: "X", supplierCost: 5, shippingCost: 2, sellPrice: 29.99, adCostPerSale: 7, shippingDays: 8, demand: 80, competition: 30, wowFactor: 70, supplierRating: 4.5 });
    assert.notEqual(full.verdict, "unknown");
    assert.equal(full.coverage, 100);
  });

  test("evidence labels every metric with its source", () => {
    const p = { name: "Lamp", source: "hunter", hunter: { trend: false }, supplier: { source: "cj", logistic: "CJPacket", linkedAt: Date.now() }, estimated: [], assumptions: { adCostPerSale: "25%" }, demand: null, competition: null, wowFactor: null, supplierRating: null, supplierCost: 6, shippingDays: 9, returnRatePct: 5, adCostPerSale: 8 };
    const e = productEvidence(p);
    assert.equal(e.metrics.supplierCost.status, "measured");
    assert.equal(e.metrics.demand.status, "unknown");
    assert.equal(e.metrics.demand.value, null);
    assert.equal(e.metrics.adCostPerSale.status, "assumption");
    assert.ok(e.confidence < 40, String(e.confidence));
    const ai = productEvidence({ ...p, demand: 70, competition: 40, wowFactor: 60, ai: { demand: 70 }, estimated: ["demand", "competition", "wowFactor"] });
    assert.equal(ai.metrics.wowFactor.status, "estimated");
    assert.ok(ai.confidence > e.confidence);
  });
});

test.after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});
