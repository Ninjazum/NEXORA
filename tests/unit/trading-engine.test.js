// Real costs, robust optimisation, the paper account's stops, and the health rules that go with trend strategies.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-eng-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
const bt = await import("../../server/trading/backtest.js");
const lab = await import("../../server/trading/lab.js");
const costs = await import("../../server/trading/costs.js");
const engine = await import("../../server/trading/engine.js");
const risk = await import("../../server/trading/risk.js");
const runner = await import("../../server/trading/runner.js");
const pf = await import("../../server/trading/portfolio.js");

const H = 3600e3;
function walk(n, seed = 3, drift = 0.0002) {
  const r = lab.rng(seed);
  let p = 100;
  return Array.from({ length: n }, (_, i) => {
    const o = p, c = o * (1 + drift + (r() - 0.5) * 0.01);
    p = c;
    return { t: Date.UTC(2025, 0, 1) + i * H, o, c, h: Math.max(o, c) * (1 + r() * 0.003), l: Math.min(o, c) * (1 - r() * 0.003), v: 1 };
  });
}
const RULES = { name: "B", long: [{ left: "close", op: ">", right: "highest:20" }], short: [{ left: "close", op: "<", right: "lowest:20" }], slAtr: 2, tpRR: 2, riskPct: 0.5, costR: 0 };

describe("simulation", () => {
  test("costs follow the price, so a tighter stop costs more R; holding adds financing", () => {
    assert.equal(bt.tradeCost({ perSideBps: 10, carryBpsPerDay: 0 }, 100, 100, 0), 0.2);
    assert.ok(Math.abs(bt.tradeCost({ perSideBps: 0, carryBpsPerDay: 5 }, 100, 100, 2 * 86400e3) - 0.1) < 1e-12);
    const c = walk(2000);
    const at = (slAtr, o) => bt.backtestCandles(c, { ...RULES, slAtr }, { costs: { perSideBps: 7 }, ...o }).stats;
    assert.ok(at(1).avgCostR > 2.5 * at(3).avgCostR);
    assert.ok(at(2).totalR < at(2, { costs: null }).totalR);
    assert.equal(bt.backtestCandles(c, { ...RULES, costR: 0.5 }, { costs: { perSideBps: 1 } }).stats.avgCostR, 0.5, "the dearer one counts");
  });

  test("prepared candles with an end give exactly the result of cut candles", () => {
    const c = walk(1500), data = bt.prepareCandles(c);
    const s = { ...RULES, trailAtr: 3, tpRR: 20, htf: { tf: "4h", long: [{ left: "close", op: ">", right: "ema:20" }], short: [] } };
    for (const end of [700, 1001, 1499]) {
      const o = { from: 210, to: end, tf: "1h" };
      assert.deepEqual(bt.backtestCandles(data, s, { ...o, end }), bt.backtestCandles(c.slice(0, end + 1), s, o));
    }
  });

  test("an open loss counts as drawdown even when the trade recovers", () => {
    const { stats } = bt.backtestCandles(walk(2000), RULES);
    assert.ok(stats.openDrawdownPct >= stats.maxDrawdownPct);
  });
});

describe("Strategy Lab", () => {
  test("optimisation does not change when the future does", () => {
    const a = walk(2000), b = a.map((c, i) => (i <= 1400 ? c : { ...c, o: c.o * 3, h: c.h * 3, l: c.l * 3, c: c.c * 3 }));
    const o = { from: 210, to: 1400, tf: "1h", costs: { perSideBps: 7 } };
    assert.deepEqual(lab.optimize(a, bt.StrategySchema.parse(RULES), o), lab.optimize(b, bt.StrategySchema.parse(RULES), o));
  });

  test("random walks are refused", () => {
    let passed = 0;
    for (let seed = 1; seed <= 12; seed++) if (lab.evaluateRules(walk(3000, seed, 0), bt.StrategySchema.parse(RULES), { tf: "1h", costs: { perSideBps: 7, carryBpsPerDay: 3 }, criteria: lab.DEFAULT_CRITERIA }).passed) passed++;
    assert.equal(passed, 0);
  });

  test("own costs replace the defaults and can be removed", () => {
    const base = costs.costModel("BTCUSD");
    assert.equal(costs.costModel("EURUSD").perSideBps < base.perSideBps, true);
    assert.equal(costs.costModel("csv"), null);
    assert.equal(costs.setCosts("BTCUSD", { perSideBps: 3, carryBpsPerDay: 1 }).perSideBps, 3);
    assert.throws(() => costs.setCosts("BTCUSD", { perSideBps: -1, carryBpsPerDay: 0 }));
    assert.deepEqual(costs.setCosts("BTCUSD", null), base);
  });
});

describe("paper account", () => {
  const open = async (o = {}) => {
    risk.updateRiskConfig({ mode: "paper", weekendTrading: true, newsBlackoutMin: 0 });
    const r = await engine.handleSignal({ symbol: "BTCUSD", action: "buy", price: 50000, sl: 49000, tp: 53000, ...o }, "manual");
    assert.equal(r.status, "executed", r.note);
    return engine.paperPositions().find((p) => p.id === r.id);
  };
  const bar = (p, i, o, h, l, c) => ({ t: p.openedAt + i * 60_000, o, h, l, c, v: 1 });

  test("candles close a position at its stop; a gap fills at the open; earlier candles are ignored", async () => {
    let p = await open();
    engine.applyPaperBars("BTCUSD", [bar(p, -1, 50000, 50000, 40000, 50000), bar(p, 1, 50000, 50100, 49500, 49600)], 60_000);
    assert.equal(engine.paperPositions().length, 1);
    engine.applyPaperBars("BTCUSD", [bar(p, 1, 50000, 50100, 48000, 49600), bar(p, 2, 49500, 49600, 48900, 49200)], 60_000);
    let t = engine.venueTrades().at(-1);
    assert.deepEqual([t.exit, t.reason, t.closedAt], [49000, "stop loss", p.openedAt + 3 * 60_000], "the first bar was already checked");
    assert.ok(t.costs > 0 && t.r < -1);
    p = await open();
    engine.applyPaperBars("BTCUSD", [bar(p, 1, 48500, 53500, 48400, 53000)], 60_000);
    t = engine.venueTrades().at(-1);
    assert.equal(t.exit, 48500);
    p = await open();
    engine.applyPaperBars("BTCUSD", [bar(p, 1, 50000, 53500, 49900, 53000)], 60_000);
    assert.equal(engine.venueTrades().at(-1).reason, "take profit");
  });

  test("a quote past the stop fills there", async () => {
    await open();
    engine.updatePrice("BTCUSD", 48200);
    assert.equal(engine.venueTrades().at(-1).exit, 48200);
  });

  test("an unprotected position blocks new entries", () => {
    const acc = { ...engine.accountSnapshot(), unprotected: 1 };
    const v = risk.evaluateSignal({ symbol: "BTCUSD", side: "buy", price: 50000, sl: 49000 }, acc);
    assert.ok(v.checks.some((c) => c.name === "Позиции без stop loss" && !c.ok));
  });
});

describe("running strategies", () => {
  test("the losing streak limit follows the win rate", () => {
    assert.equal(pf.streakLimit(undefined, 20, 8), 8);
    assert.equal(pf.streakLimit({ trades: 60, winRate: 60 }, 30, 8), 9);
    assert.ok(pf.streakLimit({ trades: 60, winRate: 35 }, 30, 8) > 15);
  });

  test("only the validated timeframe; resuming after an automatic pause starts a new health record", () => {
    const s = bt.saveStrategy({ ...RULES, name: "Runner rules" });
    bt.patchStrategy(s.id, { status: "validated", validation: { version: s.version, tf: "1h", symbol: "BTCUSD" } });
    assert.throws(() => runner.deployStrategy(s.id, { symbols: ["BTCUSD"], tf: "15m" }), /Валидирана е на 1h/);
    runner.deployStrategy(s.id, { symbols: ["BTCUSD"], tf: "1h" });
    const dep = () => bt.getStrategy(s.id).deployment;
    runner.pauseDeployment(s.id, true);
    runner.pauseDeployment(s.id, false);
    assert.equal(dep().healthFrom, undefined, "your own pause keeps the record");
    runner.pauseDeployment(s.id, true, { auto: true });
    runner.pauseDeployment(s.id, false);
    assert.ok(dep().healthFrom > 0 && !dep().paused);
    const old = Array.from({ length: 9 }, () => ({ strategy: "Runner rules", r: -1, closedAt: dep().healthFrom - 1000 }));
    assert.equal(pf.strategyHealth(bt.getStrategy(s.id), old).status, "new");
  });
});

test.after(() => { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }); // Windows: the database is still open
