import crypto from "node:crypto";
import { z } from "zod";
import { jsonFile } from "../jsonfile.js";
import { SYMBOLS } from "./symbols.js";

// Prop firm rules on top of the plain limits: the firm's own (hard) limits, how its max loss is measured,
// the profit target and the consistency rule. The NEXORA limits (maxDailyLossPct, maxTotalDrawdownPct) stay
// BELOW the firm's limits so slippage, spread and commission never push the account over.
export const DEFAULT_PROP = { enabled: false, firm: "", dayTz: "", drawdown: "static", firmDailyLossPct: 0, firmMaxLossPct: 0, profitTargetPct: 0, consistencyPct: 0, stopAtTarget: true };
function validTz(tz) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}
const PropSchema = z.object({
  enabled: z.boolean(),
  firm: z.string().max(60),
  dayTz: z.string().max(60).refine((tz) => !tz || validTz(tz), "непозната часова зона"), // the firm's day boundary, e.g. Europe/Prague
  drawdown: z.enum(["static", "eodTrailing"]), // eodTrailing = the max-loss floor trails the highest end-of-day balance
  firmDailyLossPct: z.number().min(0).max(50),
  firmMaxLossPct: z.number().min(0).max(80),
  profitTargetPct: z.number().min(0).max(100), // 0 = no target
  consistencyPct: z.number().min(0).max(100), // best day ≤ this % of the total profit (0 = no rule)
  stopAtTarget: z.boolean(), // no new entries once the target is reached
});

export const PROP_PRESETS = {
  custom: { label: "Собствени настройки" },
  conservative: { label: "Консервативен личен акаунт", riskPerTradePct: 0.5, maxDailyLossPct: 2, maxTotalDrawdownPct: 6, maxOpenPositions: 2, prop: { ...DEFAULT_PROP } },
  twoStep: { label: "Prop challenge · 2 фази (5% дневно / 10% общо)", riskPerTradePct: 0.5, maxDailyLossPct: 4, maxTotalDrawdownPct: 8, maxOpenPositions: 3, prop: { ...DEFAULT_PROP } },
  oneStep: { label: "Prop challenge · 1 фаза (3% дневно / 6% общо)", riskPerTradePct: 0.25, maxDailyLossPct: 2.5, maxTotalDrawdownPct: 5, maxOpenPositions: 2, prop: { ...DEFAULT_PROP } },
  ftmoOneStep: {
    label: "FTMO 1-Step / Free Trial · 3% дневно · 10% EOD trailing · цел 5%",
    hint: "NEXORA спира при 2,4% дневно и 8% общо — резерв под лимитите на FTMO (3% и 10%). Денят се брои по пражко време, както при FTMO. Задай началния баланс на акаунта (напр. 10 000 EUR).",
    riskPerTradePct: 0.25,
    maxDailyLossPct: 2.4,
    maxTotalDrawdownPct: 8,
    maxOpenPositions: 2,
    maxPortfolioRiskPct: 1,
    newsBlackoutMin: 30,
    prop: { enabled: true, firm: "FTMO", dayTz: "Europe/Prague", drawdown: "eodTrailing", firmDailyLossPct: 3, firmMaxLossPct: 10, profitTargetPct: 5, consistencyPct: 50, stopAtTarget: true },
  },
};
// The prop presets keep a buffer under the firm's hard limits on purpose.

export const RiskConfigSchema = z.object({
  mode: z.enum(["paper", "signals", "mt5demo"]), // paper = simulated · signals = alert only · mt5demo = executed by the EA on a demo account
  accountCurrency: z.string().length(3),
  startingBalance: z.number().positive(),
  riskPerTradePct: z.number().min(0.01).max(5),
  maxDailyLossPct: z.number().min(0.1).max(50),
  maxTotalDrawdownPct: z.number().min(0.1).max(80),
  maxOpenPositions: z.number().int().min(1).max(50),
  maxLotsPerTrade: z.number().positive().max(1000),
  minRewardRisk: z.number().min(0).max(20),
  allowedSymbols: z.array(z.string()),
  sessionStart: z.string().regex(/^\d\d:\d\d$/),
  sessionEnd: z.string().regex(/^\d\d:\d\d$/),
  weekendTrading: z.boolean(),
  oneTradePerSymbol: z.boolean(),
  onlyKnownStrategies: z.boolean(),
  aiReview: z.boolean(),
  halted: z.boolean(),
  maxPortfolioRiskPct: z.number().min(0.1).max(30), // all open risk to stops + this trade, % of balance
  maxSameCurrency: z.number().int().min(1).max(20), // positions pushing the same currency the same way
  newsBlackoutMin: z.number().int().min(0).max(240), // no automatic entries ± N min around high-impact news (0 = off)
  preset: z.string(),
  prop: PropSchema.default(DEFAULT_PROP),
  // Market Data Quality Guard for broker quotes (MT5): no entry on a frozen quote, a blown-out spread or a far-off price
  dataGuard: z.object({ quoteStaleSec: z.number().int().min(10).max(3600), maxSpreadX: z.number().min(1.2).max(20), maxDeviationPct: z.number().min(0.05).max(10) }).default({ quoteStaleSec: 120, maxSpreadX: 3, maxDeviationPct: 1 }),
});

const store = jsonFile("trading-config.json", {
  mode: "paper",
  accountCurrency: "USD",
  startingBalance: 10000,
  riskPerTradePct: 0.5,
  maxDailyLossPct: 4,
  maxTotalDrawdownPct: 8,
  maxOpenPositions: 3,
  maxLotsPerTrade: 5,
  minRewardRisk: 1,
  allowedSymbols: ["EURUSD", "GBPUSD", "USDJPY", "XAUUSD", "US30", "NAS100", "BTCUSD"],
  sessionStart: "00:00",
  sessionEnd: "23:59",
  weekendTrading: false,
  oneTradePerSymbol: true,
  onlyKnownStrategies: false,
  aiReview: false,
  halted: false,
  maxPortfolioRiskPct: 2,
  maxSameCurrency: 2,
  newsBlackoutMin: 30,
  preset: "twoStep",
  webhookSecret: crypto.randomBytes(18).toString("base64url"),
});
if (!store.get().webhookSecret) store.get().webhookSecret = crypto.randomBytes(18).toString("base64url");
if (!store.get().prop) store.get().prop = { ...DEFAULT_PROP };
if (!store.get().dataGuard) store.get().dataGuard = { quoteStaleSec: 120, maxSpreadX: 3, maxDeviationPct: 1 };
store.save();

export const getRiskConfig = () => store.get();

export function updateRiskConfig(patch) {
  const current = store.get();
  const next = { ...current, ...patch, prop: { ...DEFAULT_PROP, ...current.prop, ...(patch.prop || {}) }, dataGuard: { ...current.dataGuard, ...(patch.dataGuard || {}) } };
  if (patch.preset && PROP_PRESETS[patch.preset] && patch.preset !== "custom") {
    const { label, hint, ...values } = PROP_PRESETS[patch.preset];
    Object.assign(next, values);
  }
  // a prop profile only makes sense with NEXORA's limits under the firm's
  if (next.prop.enabled) {
    if (next.prop.firmDailyLossPct > 0 && next.maxDailyLossPct > next.prop.firmDailyLossPct) throw new Error(`Дневният лимит на NEXORA (${next.maxDailyLossPct}%) е над лимита на фирмата (${next.prop.firmDailyLossPct}%).`);
    if (next.prop.firmMaxLossPct > 0 && next.maxTotalDrawdownPct > next.prop.firmMaxLossPct) throw new Error(`Общият лимит на NEXORA (${next.maxTotalDrawdownPct}%) е над лимита на фирмата (${next.prop.firmMaxLossPct}%).`);
  }
  next.allowedSymbols = (next.allowedSymbols || []).map((s) => String(s).toUpperCase().trim()).filter(Boolean);
  const { webhookSecret, ...rest } = next;
  const parsed = RiskConfigSchema.parse(rest);
  store.set({ ...parsed, webhookSecret: current.webhookSecret });
  return store.get();
}

export function rotateWebhookSecret() {
  store.get().webhookSecret = crypto.randomBytes(18).toString("base64url");
  store.save();
  return store.get().webhookSecret;
}

/** Trading day (YYYY-MM-DD). With a prop profile it follows the firm's day boundary (FTMO: midnight in Prague). */
export function tradingDayKey(d = new Date(), cfg = store.get()) {
  const tz = cfg.prop?.enabled && cfg.prop.dayTz;
  if (tz && validTz(tz)) return d.toLocaleDateString("sv-SE", { timeZone: tz });
  return d.toLocaleDateString("sv-SE");
}

/**
 * Day rollover for an account record. `s` keeps { dayKey, dayOpenBalance, highEod, dayHistory }.
 * Returns the new daily anchor when a new day started, otherwise null.
 * With a prop profile the anchor is the HIGHER of balance and equity — stricter than either way a firm measures it.
 */
export function rollTradingDay(s, { balance, equity }, cfg = store.get()) {
  const key = tradingDayKey(new Date(), cfg);
  if (s.dayKey === key) return null;
  const prop = cfg.prop?.enabled;
  if (s.dayKey && s.dayOpenBalance != null) {
    s.dayHistory = [...(s.dayHistory || []), { day: s.dayKey, pnl: +(balance - s.dayOpenBalance).toFixed(2) }].slice(-90);
  }
  s.highEod = Math.max(s.highEod ?? cfg.startingBalance, prop ? Math.max(balance, equity) : balance);
  s.dayKey = key;
  s.dayOpenBalance = balance;
  return prop ? Math.max(balance, equity) : equity;
}

/** Loss limits for an account snapshot (money, in the account currency). */
export function riskLimits(account, cfg = store.get()) {
  const p = cfg.prop?.enabled ? cfg.prop : null;
  const start = cfg.startingBalance;
  const dayStart = account.dayStartBalance ?? start;
  // a firm's daily limit is a % of the INITIAL balance: never let a grown day anchor widen it
  const dailyLimit = ((p ? Math.min(dayStart, start) : dayStart) * cfg.maxDailyLossPct) / 100;
  const ddRef = p?.drawdown === "eodTrailing" ? Math.max(start, account.highEod ?? start) : start;
  const ddLimit = (start * cfg.maxTotalDrawdownPct) / 100;
  return {
    dailyLimit,
    ddLimit,
    ddRef,
    dailyLoss: Math.max(0, dayStart - account.equity),
    totalLoss: Math.max(0, ddRef - account.equity),
  };
}

/** Prop challenge status: floors (NEXORA's and the firm's), target progress and consistency. null without a profile. */
export function propStatus(account, cfg = store.get()) {
  const p = cfg.prop?.enabled ? cfg.prop : null;
  if (!p) return null;
  const L = riskLimits(account, cfg);
  const start = cfg.startingBalance;
  const dayStart = account.dayStartBalance ?? start;
  const target = (start * p.profitTargetPct) / 100;
  const profit = account.balance - start; // closed result, as the firm counts the target
  const todayClosed = account.dayOpenBalance != null ? account.balance - account.dayOpenBalance : 0;
  const days = [...(account.dayHistory || []), { day: "днес", pnl: +todayClosed.toFixed(2), today: true }];
  const bestDay = Math.max(0, ...days.map((d) => d.pnl));
  const dayCap = p.consistencyPct > 0 && target > 0 ? 0.9 * (p.consistencyPct / 100) * target : null;
  const r2 = (x) => +x.toFixed(2);
  return {
    firm: p.firm || "Prop",
    drawdown: p.drawdown,
    dayTz: p.dayTz || null,
    highEod: r2(L.ddRef),
    daily: { nexoraFloor: r2(dayStart - L.dailyLimit), firmFloor: p.firmDailyLossPct ? r2(dayStart - (start * p.firmDailyLossPct) / 100) : null, used: r2(L.dailyLoss), limit: r2(L.dailyLimit) },
    total: { nexoraFloor: r2(L.ddRef - L.ddLimit), firmFloor: p.firmMaxLossPct ? r2(L.ddRef - (start * p.firmMaxLossPct) / 100) : null, used: r2(L.totalLoss), limit: r2(L.ddLimit) },
    target: target > 0 ? { amount: r2(target), profit: r2(profit), pct: r2(Math.max(0, Math.min(100, (profit / target) * 100))), reached: profit >= target } : null,
    consistency: p.consistencyPct > 0 ? { maxPct: p.consistencyPct, bestDay: r2(bestDay), ratioPct: profit > 0 ? r2((bestDay / profit) * 100) : null, ok: profit <= 0 || bestDay <= (p.consistencyPct / 100) * profit, dayCap: dayCap == null ? null : r2(dayCap), todayClosed: r2(todayClosed) } : null,
    days: days.slice(-15),
  };
}

function inSession(cfg, now = new Date()) {
  const day = now.getDay();
  if (!cfg.weekendTrading && (day === 0 || day === 6)) return { ok: false, detail: "уикенд — търговията е изключена" };
  const hm = now.toTimeString().slice(0, 5);
  const ok = cfg.sessionStart <= cfg.sessionEnd ? hm >= cfg.sessionStart && hm <= cfg.sessionEnd : hm >= cfg.sessionStart || hm <= cfg.sessionEnd;
  return { ok, detail: ok ? `в сесия (${cfg.sessionStart}–${cfg.sessionEnd})` : `извън сесия ${cfg.sessionStart}–${cfg.sessionEnd}` };
}

/** Lots for a given money risk. Rounded DOWN to 0.01 so risk never exceeds the budget. */
import { positionSize } from "../../packages/risk-engine/index.js";
export { positionSize };

/**
 * Hard risk gate. Every order — webhook, manual or anything the AI suggests — passes through here,
 * and nothing in NEXORA can open a position without approved === true.
 */
export function evaluateSignal(signal, account, { knownStrategies = [], enabledStrategies = [], sizer = null, symbolKnown = null, extraChecks = [], riskScale = null } = {}) {
  const cfg = store.get();
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok, detail });

  add("Kill switch", !cfg.halted, cfg.halted ? "търговията е спряна ръчно" : "активна");
  for (const c of extraChecks) add(c.name, c.ok, c.detail);
  const known = symbolKnown ? symbolKnown(signal.symbol) : Boolean(SYMBOLS[signal.symbol]);
  add("Символ", known, known ? signal.symbol : sizer ? `${signal.symbol} не е намерен при брокера` : `непознат символ ${signal.symbol} — добави го в symbols.js`);
  add("Разрешен символ", cfg.allowedSymbols.includes(signal.symbol), cfg.allowedSymbols.includes(signal.symbol) ? "в списъка" : "не е в списъка с разрешени");
  const session = inSession(cfg);
  add("Сесия", session.ok, session.detail);

  if (signal.strategy) {
    const known = knownStrategies.includes(signal.strategy);
    if (cfg.onlyKnownStrategies) add("Стратегия", known, known ? signal.strategy : `„${signal.strategy}“ не е запазена в Trading Bots`);
    if (known) add("Бот активен", enabledStrategies.includes(signal.strategy), enabledStrategies.includes(signal.strategy) ? "включен" : "ботът е изключен");
  } else if (cfg.onlyKnownStrategies) {
    add("Стратегия", false, "сигналът няма поле strategy");
  }

  const price = signal.price;
  const hasSl = Number.isFinite(signal.sl) && signal.sl > 0;
  const slSideOk = hasSl && (signal.side === "buy" ? signal.sl < price : signal.sl > price);
  // A stop loss is mandatory: without it the position size (and the loss) is unbounded.
  add("Stop loss", slSideOk, !hasSl ? "липсва stop loss" : slSideOk ? `SL ${signal.sl}` : "SL е от грешната страна на цената");

  if (Number.isFinite(signal.tp) && signal.tp > 0 && hasSl) {
    const tpSideOk = signal.side === "buy" ? signal.tp > price : signal.tp < price;
    const rr = Math.abs(signal.tp - price) / Math.abs(price - signal.sl);
    add("Reward : Risk", tpSideOk && rr >= cfg.minRewardRisk, tpSideOk ? `1 : ${rr.toFixed(2)} (мин. ${cfg.minRewardRisk})` : "TP е от грешната страна");
  }

  // a position without a stop can lose any amount: the limits below cannot be kept while it is open
  if (account.unprotected) add("Позиции без stop loss", false, `${account.unprotected} без stop loss — сложи stop в MT5, за да се отварят нови`);

  const openCount = account.positions.length;
  add("Отворени позиции", openCount < cfg.maxOpenPositions, `${openCount} / ${cfg.maxOpenPositions}`);
  if (cfg.oneTradePerSymbol) {
    const dup = account.positions.some((p) => p.symbol === signal.symbol);
    add("Една позиция на символ", !dup, dup ? "вече има отворена позиция" : "няма");
  }

  // Money limits: today's realised + floating loss + risk already open + this trade's risk.
  // the Portfolio Manager may only shrink a strategy's risk: the multiplier is clamped to [0, 1]
  const scale = riskScale ? Math.max(0, Math.min(1, Number(riskScale.scale) || 0)) : 1;
  if (riskScale) add("Портфейл", scale > 0, scale > 0 ? riskScale.detail : `стратегията няма дял от риска — ${riskScale.detail}`);
  const riskAmount = ((account.balance * cfg.riskPerTradePct) / 100) * scale;
  const { dailyLimit, ddLimit, dailyLoss: dailyLossNow, totalLoss: totalLossNow, ddRef } = riskLimits(account, cfg);
  const projectedDaily = dailyLossNow + account.openRisk + riskAmount;
  const projectedTotal = totalLossNow + account.openRisk + riskAmount;
  add("Дневна загуба", projectedDaily <= dailyLimit, `${projectedDaily.toFixed(0)} от лимит ${dailyLimit.toFixed(0)} ${cfg.accountCurrency} (при SL)`);
  const trailing = cfg.prop?.enabled && cfg.prop.drawdown === "eodTrailing";
  add("Максимален drawdown", projectedTotal <= ddLimit, `${projectedTotal.toFixed(0)} от лимит ${ddLimit.toFixed(0)} ${cfg.accountCurrency} (при SL${trailing ? `, спрямо най-високия EOD баланс ${ddRef.toFixed(0)}` : ""})`);
  const prop = propStatus(account, cfg);
  if (prop?.target && cfg.prop.stopAtTarget) add("Цел на challenge", !prop.target.reached, prop.target.reached ? `целта ${prop.target.amount} е постигната — без нови сделки, провери в ${prop.firm}` : `${prop.target.profit} от ${prop.target.amount}`);
  if (prop?.consistency?.dayCap != null) {
    const over = prop.consistency.todayClosed >= prop.consistency.dayCap;
    add("Консистентност", !over, over ? `днес вече +${prop.consistency.todayClosed} (таван ${prop.consistency.dayCap}) — правило ${prop.consistency.maxPct}% на ${prop.firm}` : `днес ${prop.consistency.todayClosed} от таван ${prop.consistency.dayCap}`);
  }

  // Portfolio: total risk to all stops, and currency concentration (long EURUSD + long GBPUSD = 2× short USD).
  const portfolioLimit = (account.balance * (cfg.maxPortfolioRiskPct ?? 2)) / 100;
  add("Портфейлен риск", account.openRisk + riskAmount <= portfolioLimit + 1e-9, `${(account.openRisk + riskAmount).toFixed(0)} от ${portfolioLimit.toFixed(0)} ${cfg.accountCurrency} (${cfg.maxPortfolioRiskPct ?? 2}% от баланса)`);
  const legs = (sym, side) => {
    const sp = SYMBOLS[sym];
    const base = sp?.base ?? sym.slice(0, 3), quote = sp?.quote ?? sym.slice(3, 6);
    const d = side === "buy" ? 1 : -1;
    return /^[A-Z]{3}$/.test(base) && base.length === 3 ? [[base, d], [quote, -d]] : [[quote, 0]];
  };
  const exposure = new Map();
  for (const p of account.positions) for (const [c, d] of legs(p.symbol, p.side)) if (d) exposure.set(`${c}${d}`, (exposure.get(`${c}${d}`) || 0) + 1);
  const crowded = legs(signal.symbol, signal.side).filter(([c, d]) => d && (exposure.get(`${c}${d}`) || 0) >= (cfg.maxSameCurrency ?? 2));
  add("Валутна концентрация", !crowded.length, crowded.length ? crowded.map(([c, d]) => `${d > 0 ? "дълга" : "къса"} ${c}: вече ${exposure.get(`${c}${d}`)} позиции`).join(", ") : "в лимита");

  let lots = 0;
  if (hasSl && sizer) {
    // Broker-side sizing (MT5): uses the broker's own tick value and volume step.
    const size = sizer(signal.symbol, price, signal.sl, riskAmount);
    lots = Math.min(size.lots, cfg.maxLotsPerTrade);
    add("Размер на позиция", lots > 0, lots < size.lots ? `${lots} лота (ограничено от макс. лотове)` : size.detail);
  } else if (hasSl && SYMBOLS[signal.symbol]) {
    const size = positionSize({ symbol: signal.symbol, entry: price, stopLoss: signal.sl, riskAmount, accountCurrency: cfg.accountCurrency, rates: account.rates });
    lots = Math.min(size.lots, cfg.maxLotsPerTrade);
    add("Размер на позиция", lots >= 0.01, size.vpp == null ? `няма курс за ${SYMBOLS[signal.symbol].quote}→${cfg.accountCurrency}` : `${lots} лота · риск ${(lots * size.distance * size.vpp).toFixed(2)} ${cfg.accountCurrency}`);
  }

  const approved = checks.every((c) => c.ok);
  return { approved, checks, lots, riskAmount: +riskAmount.toFixed(2) };
}
