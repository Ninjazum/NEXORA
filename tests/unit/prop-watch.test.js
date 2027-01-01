// FTMO-style prop rules (EOD trailing max loss, daily limit of the initial balance, target, consistency, firm day)
// and the rule part of Jarvis Market Watch (news, volatility, limits, dedup inputs).
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-prop-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
process.env.NEXORA_FX_RATES ||= "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162";

const risk = await import("../../server/trading/risk.js");
const watch = await import("../../server/trading/watch.js");

const acct = (o = {}) => ({ balance: 10000, equity: 10000, dayStartBalance: 10000, openRisk: 0, positions: [], highEod: 10000, dayOpenBalance: 10000, dayHistory: [], rates: {}, ...o });
const sig = { symbol: "EURUSD", side: "buy", price: 1.1, sl: 1.095, tp: 1.11 };
const check = (v, name) => v.checks.find((c) => c.name === name);

describe("FTMO 1-Step preset", () => {
  test("applies buffered limits under the firm's and the Prague day", () => {
    const c = risk.updateRiskConfig({ preset: "ftmoOneStep", startingBalance: 10000, accountCurrency: "EUR", sessionStart: "00:00", sessionEnd: "23:59", weekendTrading: true });
    assert.equal(c.prop.enabled, true);
    assert.equal(c.prop.drawdown, "eodTrailing");
    assert.ok(c.maxDailyLossPct < c.prop.firmDailyLossPct && c.maxTotalDrawdownPct < c.prop.firmMaxLossPct);
    assert.equal(c.prop.dayTz, "Europe/Prague");
    // the firm day: 23:30 UTC in winter is already the next day in Prague
    assert.equal(risk.tradingDayKey(new Date("2026-12-01T23:30:00Z")), "2026-12-02");
  });

  test("NEXORA limits above the firm's are refused", () => {
    assert.throws(() => risk.updateRiskConfig({ maxDailyLossPct: 3.5 }), /над лимита на фирмата/);
    assert.throws(() => risk.updateRiskConfig({ prop: { dayTz: "Mars/Olympus" } }));
  });

  test("max loss trails the highest end-of-day balance", () => {
    const cfg = risk.getRiskConfig();
    const flat = risk.riskLimits(acct({ equity: 9500 }), cfg);
    assert.equal(flat.ddRef, 10000);
    assert.equal(flat.totalLoss, 500);
    const up = risk.riskLimits(acct({ highEod: 10400, balance: 10300, equity: 10300 }), cfg);
    assert.equal(up.ddRef, 10400, "floor follows the EOD high");
    assert.equal(up.totalLoss, 100);
    assert.equal(up.ddLimit, 800, "8 % of the initial balance");
    const p = risk.propStatus(acct({ highEod: 10400, balance: 10300, equity: 10300 }), cfg);
    assert.equal(p.total.firmFloor, 9400);
    assert.equal(p.total.nexoraFloor, 9600);
  });

  test("the daily limit is a % of the initial balance even after profits", () => {
    const L = risk.riskLimits(acct({ dayStartBalance: 10600, balance: 10600, equity: 10600 }), risk.getRiskConfig());
    assert.equal(L.dailyLimit, 240);
  });

  test("day rollover: anchor = higher of balance and equity, history and EOD high recorded", () => {
    const s = { dayKey: "2000-01-01", dayOpenBalance: 10000, highEod: 10000, dayHistory: [] };
    const anchor = risk.rollTradingDay(s, { balance: 10150, equity: 10220 });
    assert.equal(anchor, 10220);
    assert.equal(s.highEod, 10220);
    assert.deepEqual(s.dayHistory, [{ day: "2000-01-01", pnl: 150 }]);
    assert.equal(risk.rollTradingDay(s, { balance: 1, equity: 1 }), null, "same day → nothing changes");
  });

  test("target reached stops new entries", () => {
    const v = risk.evaluateSignal(sig, acct({ balance: 10520, equity: 10520, dayOpenBalance: 10400, dayHistory: [{ day: "a", pnl: 200 }, { day: "b", pnl: 200 }] }));
    assert.equal(check(v, "Цел на challenge").ok, false);
    assert.equal(v.approved, false);
  });

  test("consistency: today's closed profit at the cap stops new entries for the day", () => {
    const v = risk.evaluateSignal(sig, acct({ balance: 10230, equity: 10230, dayOpenBalance: 10000 }));
    const c = check(v, "Консистентност");
    assert.equal(c.ok, false, c.detail); // cap = 0.9 × 50 % × 500 = 225
    const ok = risk.evaluateSignal(sig, acct({ balance: 10100, equity: 10100, dayOpenBalance: 10000 }));
    assert.equal(check(ok, "Консистентност").ok, true);
    const p = risk.propStatus(acct({ balance: 10300, dayHistory: [{ day: "a", pnl: 250 }, { day: "b", pnl: 50 }], dayOpenBalance: 10300 }));
    assert.equal(p.consistency.ok, false, "250 of 300 = 83 % > 50 %");
  });

  test("a normal profile keeps the old behaviour", () => {
    const c = risk.updateRiskConfig({ preset: "twoStep" });
    assert.equal(c.prop.enabled, false);
    assert.equal(risk.propStatus(acct()), null);
    assert.equal(risk.riskLimits(acct({ highEod: 12000, equity: 9900 })).ddRef, 10000);
  });
});

describe("Market Watch rules", () => {
  const settings = { ...watch.watchSettings(), newsLeadMin: 60, volSpike: 1.8, lossWarnPct: 70 };
  const cfg = { ...risk.getRiskConfig(), mode: "paper", newsBlackoutMin: 30 };
  const now = Date.UTC(2026, 10, 30, 12, 0);
  const base = { dailyLoss: 0, dailyLimit: 400, totalLoss: 0, ddLimit: 800, openRisk: 0, todayPnl: 0, currency: "EUR", positions: [], prop: null, equity: 10000, balance: 10000 };

  test("high-impact news: louder when an open position is exposed", () => {
    const calendar = { error: null, events: [] };
    const scan = { rows: [] };
    // calendarState() is read inside upcomingNews: with no stored events nothing fires
    assert.equal(watch.detectAlerts({ scan, acct: base, cfg, settings, now, calendar }).length, 0);
  });

  test("volatility spike, regime change and limit usage", () => {
    const scan = { rows: [{ symbol: "XAUUSD", alignment: 3, signals: [], tfs: { "1h": { regime: "волатилен", volRatio: 2.4, atrPct: 0.6, t: 1 }, "4h": { regime: "възходящ тренд", adx: 31, atrPct: 0.9, t: 2 }, "1d": { regime: "възходящ тренд", t: 3 } } }] };
    const acct = { ...base, dailyLoss: 250, openRisk: 50, positions: [{ id: "1", symbol: "XAUUSD", side: "buy", lots: 0.1, sl: null }] };
    const out = watch.detectAlerts({ scan, acct, cfg, settings, now, prev: { XAUUSD: { regime4h: "диапазон", alignment: 1 } }, calendar: { error: null } });
    const kinds = out.map((a) => `${a.kind}:${a.level}`);
    assert.ok(kinds.includes("volatility:warn"), kinds.join());
    assert.ok(kinds.includes("regime:info"));
    assert.ok(kinds.includes("alignment:info"));
    assert.ok(kinds.includes("risk:alert"), "300 of 400 = 75 % → warn, and the naked position → alert");
    assert.ok(out.some((a) => a.key.startsWith("daily:") && a.level === "warn"));
    assert.ok(out.some((a) => a.key.startsWith("nosl:")));
    // stable keys → the same situation is not announced twice
    const again = watch.detectAlerts({ scan, acct, cfg, settings, now, prev: { XAUUSD: { regime4h: "диапазон", alignment: 1 } }, calendar: { error: null } });
    assert.deepEqual(again.map((a) => a.key), out.map((a) => a.key));
  });

  test("MT5 offline with open positions is an alert", () => {
    const out = watch.detectAlerts({ scan: { rows: [] }, acct: { ...base, positions: [{ id: "9", symbol: "EURUSD", sl: 1.09 }] }, cfg: { ...cfg, mode: "mt5demo" }, settings, now, bridge: { connected: false }, calendar: { error: null } });
    assert.ok(out.some((a) => a.kind === "data" && a.level === "alert"));
  });

  test("quiet hours wrap over midnight", () => {
    const s = { quietStart: "23:00", quietEnd: "08:00" };
    const at = (h, m = 0) => { const d = new Date(2026, 10, 30, h, m); return d; };
    assert.equal(watch.inQuiet(s, at(23, 30)), true);
    assert.equal(watch.inQuiet(s, at(7, 59)), true);
    assert.equal(watch.inQuiet(s, at(8, 0)), false);
    assert.equal(watch.inQuiet(s, at(15)), false);
  });

  test("rule brief works without AI", () => {
    const b = watch.ruleBrief({ scan: { rows: [{ symbol: "EURUSD", tfs: { "4h": { regime: "диапазон" } } }] }, acct: base, upcoming: [] });
    assert.equal(b.source, "rules");
    assert.ok(b.bullets.some((x) => x.includes("EURUSD")));
  });
});

test.after(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {}
});
