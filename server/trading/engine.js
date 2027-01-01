import crypto from "node:crypto";
import { z } from "zod";
import { jsonFile } from "../jsonfile.js";
import { bus, log } from "../bus.js";
import { SYMBOLS, normalizeSymbol, valuePerPoint } from "./symbols.js";
import { getRiskConfig, evaluateSignal, riskLimits, propStatus, rollTradingDay, tradingDayKey } from "./risk.js";
import { mt5Snapshot, mt5Status, mt5Sizer, mt5Knows, mt5InFlight, queueOrder, queueClose, queueCloseTicket, queueCloseAll, resetMt5Tracking } from "./mt5.js";
import { newsBlackout } from "./calendar.js";
import { quoteCheck } from "./data-quality.js";
import { costModel } from "./costs.js";
import { tradeCost } from "../../packages/backtest/index.js";

const store = jsonFile("trading-account.json", {
  balance: null,
  dayKey: null,
  dayStartBalance: null,
  positions: [],
  trades: [],
  signals: [],
  prices: {},
  equityHistory: [],
});

let strategyProvider = () => ({ known: [], enabled: [] });
let reviewer = null; // async (signal, context) => { verdict, confidence, reasoning } | null
let tradingGate = null; // async (raw, source) => "execute" | "approval" | "alert"  (set by the Autopilot)
export const setTradingGate = (fn) => (tradingGate = fn);
let riskScaler = null; // (strategyName) => { scale 0..1, detail } — set by the Portfolio Manager
export const setRiskScaler = (fn) => (riskScaler = fn);

export const setStrategyProvider = (fn) => (strategyProvider = fn);
export const setSignalReviewer = (fn) => (reviewer = fn);

const id = () => crypto.randomUUID().slice(0, 8);
const dayKey = (d = new Date()) => tradingDayKey(d); // YYYY-MM-DD (local, or the prop firm's day)

function acct() {
  const a = store.get();
  const cfg = getRiskConfig();
  if (a.balance == null) {
    a.balance = cfg.startingBalance;
    a.dayStartBalance = cfg.startingBalance;
    a.equityHistory = [{ t: Date.now(), equity: cfg.startingBalance }];
  }
  return a;
}

function rates(a) {
  const r = {};
  for (const [s, p] of Object.entries(a.prices)) if (s.length === 6) r[s] = p.price;
  return r;
}

function vpp(a, symbol, price) {
  return valuePerPoint(symbol, price, getRiskConfig().accountCurrency, rates(a)) ?? 0;
}

function positionPnl(a, p, price = a.prices[p.symbol]?.price ?? p.entry) {
  const dir = p.side === "buy" ? 1 : -1;
  return (price - p.entry) * dir * p.lots * vpp(a, p.symbol, price);
}

const activeVenue = () => (getRiskConfig().mode === "mt5demo" ? "mt5" : "paper");

/**
 * The account the risk engine works against: the MT5 demo account in mt5demo mode
 * (live from the EA), otherwise the simulated paper account.
 */
export function accountSnapshot() {
  if (activeVenue() === "mt5") {
    const m = mt5Snapshot();
    if (m) return m;
  }
  return paperSnapshot();
}

/** Paper account: balance, floating P/L, equity, risk still open to stop losses. */
function paperSnapshot() {
  const a = acct();
  rollDay(a);
  const cfg = getRiskConfig();
  const positions = a.positions.map((p) => {
    const price = a.prices[p.symbol]?.price ?? p.entry;
    return { ...p, price, pnl: +positionPnl(a, p, price).toFixed(2) };
  });
  const floating = positions.reduce((s, p) => s + p.pnl, 0);
  const equity = a.balance + floating;
  const openRisk = a.positions.reduce((s, p) => {
    const dir = p.side === "buy" ? 1 : -1;
    const lossToSl = (p.entry - p.sl) * dir; // positive if SL is below entry for buys
    return s + Math.max(0, lossToSl) * p.lots * vpp(a, p.symbol, p.entry);
  }, 0);
  const base = { balance: a.balance, equity, dayStartBalance: a.dayStartBalance, highEod: a.highEod, dayOpenBalance: a.dayOpenBalance, dayHistory: a.dayHistory };
  const { dailyLimit, ddLimit, dailyLoss, totalLoss } = riskLimits(base, cfg);
  return {
    venue: "paper",
    mode: cfg.mode,
    halted: cfg.halted,
    currency: cfg.accountCurrency,
    startingBalance: cfg.startingBalance,
    balance: +a.balance.toFixed(2),
    equity: +equity.toFixed(2),
    floating: +floating.toFixed(2),
    openRisk: +openRisk.toFixed(2),
    dayStartBalance: +a.dayStartBalance.toFixed(2),
    todayPnl: +(equity - a.dayStartBalance).toFixed(2),
    dailyLoss: +dailyLoss.toFixed(2),
    dailyLimit: +dailyLimit.toFixed(2),
    totalLoss: +totalLoss.toFixed(2),
    ddLimit: +ddLimit.toFixed(2),
    highEod: a.highEod ?? null,
    dayOpenBalance: a.dayOpenBalance ?? null,
    dayHistory: a.dayHistory ?? [],
    prop: propStatus(base, cfg),
    positions,
    prices: a.prices,
    rates: rates(a),
  };
}

function rollDay(a) {
  if (a.dayKey === dayKey()) return;
  const floating = a.positions.reduce((s, p) => s + positionPnl(a, p), 0);
  const anchor = rollTradingDay(a, { balance: a.balance, equity: a.balance + floating });
  if (anchor != null) {
    a.dayStartBalance = anchor;
    store.save();
  }
}

function emit() {
  bus.emit("trading", tradingState());
}

export function tradingState() {
  const a = acct();
  const venue = activeVenue();
  const trades = a.trades.filter((t) => (t.venue || "paper") === venue);
  return {
    venue,
    mt5: mt5Status(),
    account: accountSnapshot(),
    signals: a.signals.slice(-60).reverse(),
    trades: trades.slice(-300).reverse(),
    stats: journalStats(trades),
    equityHistory: a.equityHistory.filter((e) => (e.venue || "paper") === venue).slice(-500),
  };
}

// ── prices & stops ───────────────────────────────────────────

export function updatePrice(symbol, price, source = "webhook", persist = true) {
  const a = acct();
  if (!Number.isFinite(price) || price <= 0) return;
  a.prices[symbol] = { price, ts: Date.now(), source };
  // Simulated stop-loss / take-profit fills at the stop level.
  for (const p of [...a.positions]) {
    if (p.symbol !== symbol) continue;
    const hitSl = p.side === "buy" ? price <= p.sl : price >= p.sl;
    const hitTp = p.tp && (p.side === "buy" ? price >= p.tp : price <= p.tp);
    // the price we see is already past the stop: a real stop order fills there, not back at its level
    if (hitSl) closePosition(p.id, price, "stop loss");
    else if (hitTp) closePosition(p.id, p.tp, "take profit");
  }
  if (persist) store.save();
}

/** Open positions of the simulated account, whatever venue is active. */
export const paperPositions = () => acct().positions;

/**
 * Check paper positions against closed candles, as a broker would: a bar that reaches the stop closes the position, at
 * the bar's open when it gapped past the level. If both levels are inside one bar, the stop is assumed first.
 */
export function applyPaperBars(symbol, bars, barMs) {
  const a = acct();
  if (!bars.length) return;
  for (const p of [...a.positions]) {
    if (p.symbol !== symbol) continue;
    const buy = p.side === "buy";
    for (const b of bars) {
      if (b.t < (p.checkedTo ?? p.openedAt)) continue;
      if (buy ? b.l <= p.sl : b.h >= p.sl) {
        closePosition(p.id, buy ? Math.min(p.sl, b.o) : Math.max(p.sl, b.o), "stop loss", b.t + barMs);
        break;
      }
      if (p.tp && (buy ? b.h >= p.tp : b.l <= p.tp)) {
        closePosition(p.id, p.tp, "take profit", b.t + barMs);
        break;
      }
      p.checkedTo = b.t + barMs;
    }
  }
  const last = bars.at(-1);
  if (!(a.prices[symbol]?.ts > last.t + barMs)) a.prices[symbol] = { price: last.c, ts: last.t + barMs, source: "candles" };
  store.save();
}

/** Every closed trade of the active venue (tradingState() carries only the newest ones for the screen). */
export const venueTrades = () => acct().trades.filter((t) => (t.venue || "paper") === activeVenue());

/** Move the stop of a paper position (trailing). Only tightening is allowed. */
export function updatePositionSl(positionId, sl) {
  const a = acct();
  const p = a.positions.find((x) => x.id === positionId);
  if (!p) return null;
  const tighter = p.side === "buy" ? sl > p.sl : sl < p.sl;
  if (!tighter) return p;
  p.sl = sl;
  store.save();
  emit();
  return p;
}

export function closePosition(positionId, price, reason = "manual", at = Date.now()) {
  const a = acct();
  const i = a.positions.findIndex((p) => p.id === positionId);
  if (i < 0) throw new Error("Няма такава позиция.");
  const p = a.positions[i];
  const exit = Number.isFinite(price) && price > 0 ? price : a.prices[p.symbol]?.price ?? p.entry;
  // commission, spread and swap: the same costs the backtest charges, so the two can be compared
  const model = costModel(p.symbol);
  const costs = model ? +(tradeCost(model, p.entry, exit, at - p.openedAt) * p.lots * vpp(a, p.symbol, exit)).toFixed(2) : 0;
  const pnl = +(positionPnl(a, p, exit) - costs).toFixed(2);
  a.positions.splice(i, 1);
  a.balance = +(a.balance + pnl).toFixed(2);
  const trade = {
    id: p.id,
    venue: "paper",
    symbol: p.symbol,
    side: p.side,
    lots: p.lots,
    entry: p.entry,
    exit,
    sl: p.sl,
    tp: p.tp,
    risk: p.risk,
    costs,
    pnl,
    r: p.risk ? +(pnl / p.risk).toFixed(2) : null,
    strategy: p.strategy,
    timeframe: p.timeframe,
    source: p.source,
    openedAt: p.openedAt,
    closedAt: at,
    reason,
    notes: "",
    tags: [],
  };
  a.trades.push(trade);
  a.equityHistory.push({ t: Date.now(), venue: "paper", equity: paperSnapshot().equity });
  if (a.equityHistory.length > 2000) a.equityHistory.shift();
  store.save();
  const sign = pnl >= 0 ? "+" : "";
  log(pnl >= 0 ? "ok" : "warn", "trading", `Затворена ${p.side.toUpperCase()} ${p.symbol} · ${sign}${pnl} (${trade.r ?? "—"}R) · ${reason}`);
  bus.emit("trading.event", { kind: pnl >= 0 ? "win" : "loss", title: `${p.symbol} затворена · ${sign}${pnl} ${getRiskConfig().accountCurrency}`, text: `${p.side.toUpperCase()} ${p.lots} лота · ${p.entry} → ${exit} · ${trade.r ?? "—"}R · ${reason}` });
  emit();
  return trade;
}

// ── the signal pipeline ──────────────────────────────────────

const num = z.preprocess((v) => (v === "" || v == null ? undefined : Number(String(v).replace(",", "."))), z.number().finite().optional());

export const SignalSchema = z.object({
  symbol: z.string().min(1),
  action: z.string().transform((s) => s.toLowerCase().trim()),
  price: num,
  sl: num,
  tp: num,
  strategy: z.string().max(80).optional(),
  timeframe: z.string().max(20).optional(),
  comment: z.string().max(500).optional(),
});

const ACTIONS = { buy: "buy", long: "buy", sell: "sell", short: "sell", close: "close", exit: "close", flat: "close", close_all: "close_all", price: "price" };

/**
 * TradingView → validate → (AI review) → risk engine → paper execution / alert → journal.
 * Returns the signal record with its status and every risk check.
 */
export async function handleSignal(raw, source = "webhook", { preApproved = false } = {}) {
  let a = acct();
  rollDay(a);
  const parsed = SignalSchema.safeParse(raw);
  if (!parsed.success) throw new Error("Невалиден сигнал: " + parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  const s = parsed.data;
  const action = ACTIONS[s.action];
  if (!action) throw new Error(`Непознато действие „${s.action}“. Използвай buy, sell, close или price.`);
  const symbol = normalizeSymbol(s.symbol);
  const price = s.price ?? a.prices[symbol]?.price;
  if (action !== "close_all" && !(price > 0)) throw new Error("Липсва цена (поле price). В TradingView използвай {{close}}.");

  if (price > 0) updatePrice(symbol, price, source);
  if (action === "price") {
    emit();
    return { status: "price", symbol, price };
  }

  const record = {
    id: id(),
    ts: Date.now(),
    source,
    symbol,
    side: action === "buy" || action === "sell" ? action : null,
    action,
    price,
    sl: s.sl,
    tp: s.tp,
    strategy: s.strategy,
    timeframe: s.timeframe,
    comment: s.comment,
    status: "received",
    checks: [],
    review: null,
  };
  a.signals.push(record);
  if (a.signals.length > 500) a.signals.shift();

  let cfg = getRiskConfig();

  if ((action === "close" || action === "close_all") && cfg.mode === "mt5demo") {
    // Closing is allowed even when trading is halted — it only reduces risk.
    const st = mt5Status();
    if (!st.connected) {
      record.status = "rejected";
      record.note = `MT5: ${st.blocked}`;
    } else {
      // a strategy closes its own positions only, as on the paper account ("NEXORA" = ours, strategy no longer known)
      const own = action === "close" && s.strategy ? mt5Snapshot().positions.filter((p) => p.symbol === symbol && p.source === "nexora" && [s.strategy, "NEXORA"].includes(p.strategy)) : null;
      if (own) for (const p of own) queueCloseTicket(p.ticket, record.id);
      else if (action === "close_all") queueCloseAll(record.id);
      else queueClose({ signalId: record.id, symbol });
      record.status = own && !own.length ? "ignored" : "queued";
      record.note = own && !own.length ? "няма отворени позиции на тази стратегия" : `изпратено към MT5 (${action})`;
    }
    store.save();
    emit();
    return record;
  }

  if (action === "close" || action === "close_all") {
    const targets = a.positions.filter((p) => action === "close_all" || (p.symbol === symbol && (!s.strategy || p.strategy === s.strategy)));
    for (const p of targets) closePosition(p.id, p.symbol === symbol ? price : undefined, `сигнал ${action}`);
    record.status = targets.length ? "closed" : "ignored";
    record.note = targets.length ? `затворени ${targets.length}` : "няма отворени позиции";
    store.save();
    emit();
    return record;
  }

  // Optional AI second opinion. It can only veto — it can never enlarge a position or skip a risk check.
  if (cfg.aiReview && reviewer) {
    try {
      record.review = await reviewer({ ...s, symbol, side: action, price }, { ...accountSnapshot(), knownStrategies: strategyProvider().known });
    } catch (err) {
      record.review = { verdict: "approve", confidence: 0, reasoning: `AI прегледът не успя (${err.message}); продължавам само с риск проверките.` };
    }
    if (record.review?.verdict === "veto") {
      record.status = "vetoed";
      store.save();
      log("warn", "trading", `AI отхвърли ${action.toUpperCase()} ${symbol}: ${record.review.reasoning.slice(0, 100)}`);
      bus.emit("trading.event", { kind: "veto", title: `AI вето · ${action.toUpperCase()} ${symbol}`, text: record.review.reasoning });
      emit();
      return record;
    }
  }

  // Everything below reads the CURRENT account and settings: another signal may have opened a position, or you may have
  // stopped trading, while the AI review was running.
  const assess = () => {
    a = acct(); // the paper account may have been reset meanwhile
    cfg = getRiskConfig();
    const snap = accountSnapshot();
    const strategies = strategyProvider();
    const mt5Mode = cfg.mode === "mt5demo";
    if (mt5Mode) {
      const onTheWay = mt5InFlight();
      snap.positions = [...snap.positions, ...onTheWay];
      snap.openRisk += onTheWay.reduce((sum, p) => sum + p.risk, 0);
    }
    const bridge = mt5Mode ? mt5Status() : null;
    const extraChecks = [];
    if (mt5Mode) extraChecks.push({ name: "MT5 мост", ok: bridge.ready, detail: bridge.ready ? `демо #${bridge.account.login} · ${bridge.account.server}` : bridge.blocked });
    if (mt5Mode && bridge.connected) {
      const q = quoteCheck(symbol, price, cfg.dataGuard);
      extraChecks.push({ name: "Котировка", ok: q.ok, detail: q.detail });
    }
    if (source !== "manual" && cfg.newsBlackoutMin > 0) {
      const ev = newsBlackout(symbol, cfg.newsBlackoutMin);
      extraChecks.push({ name: "Новини", ok: !ev, detail: ev ? `${ev.currency} ${ev.title} в ${new Date(ev.time).toTimeString().slice(0, 5)} (±${cfg.newsBlackoutMin} мин.)` : `няма важни новини ±${cfg.newsBlackoutMin} мин.` });
    }
    return evaluateSignal({ ...s, symbol, side: action, price }, snap, {
      knownStrategies: strategies.known,
      enabledStrategies: strategies.enabled,
      ...(mt5Mode
        ? {
            sizer: mt5Sizer,
            symbolKnown: mt5Knows,
          }
        : {}),
      extraChecks,
      riskScale: source === "strategy" && riskScaler && s.strategy ? riskScaler(s.strategy) : null,
    });
  };
  const reject = (verdict) => {
    record.status = "rejected";
    const failed = verdict.checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`);
    record.note = failed.join(" · ");
    store.save();
    log("warn", "trading", `Отхвърлен ${action.toUpperCase()} ${symbol} → ${failed[0]}`);
    bus.emit("trading.event", { kind: "reject", title: `Отхвърлен сигнал · ${action.toUpperCase()} ${symbol}`, text: failed.join("\n") });
    emit();
    return record;
  };
  let verdict = assess();
  record.checks = verdict.checks;
  record.lots = verdict.lots;
  if (!verdict.approved) return reject(verdict);

  // Autopilot: the trading engine's mode decides whether a risk-approved signal executes, waits for you, or is only an alert.
  let gate = "execute";
  if (!preApproved && tradingGate) gate = await tradingGate({ ...s, symbol, action, price }, source).catch(() => "alert");
  if (gate === "execute") {
    // the last word, with no waiting between this check and the order
    verdict = assess();
    record.checks = verdict.checks;
    record.lots = verdict.lots;
    if (!verdict.approved) return reject(verdict);
  }
  if (gate === "approval") {
    record.status = "awaiting";
    record.note = `чака одобрение в Autopilot · ${verdict.lots} лота`;
    store.save();
    log("info", "trading", `${action.toUpperCase()} ${symbol} чака одобрение (Assisted режим)`);
    emit();
    return record;
  }
  if (cfg.mode === "signals" || gate === "alert") {
    record.status = "alerted";
    if (gate === "alert" && cfg.mode !== "signals") record.note = "Trading Engine е в ръчен режим/спрян — само известие";
    store.save();
    log("ok", "trading", `Сигнал ${action.toUpperCase()} ${symbol} @ ${price} · ${verdict.lots} лота (само известие)`);
    bus.emit("trading.event", { kind: "signal", title: `Сигнал · ${action.toUpperCase()} ${symbol} @ ${price}`, text: `SL ${s.sl} · TP ${s.tp ?? "—"} · препоръчан размер ${verdict.lots} лота · ${s.strategy ?? ""}` });
    emit();
    return record;
  }

  if (cfg.mode === "mt5demo") {
    const risk = mt5Sizer(symbol, price, s.sl, verdict.riskAmount).risk ?? verdict.riskAmount;
    queueOrder({ signalId: record.id, symbol, side: action, lots: verdict.lots, price, sl: s.sl, tp: s.tp, strategy: s.strategy ?? null, timeframe: s.timeframe ?? null, source, risk });
    record.status = "queued";
    record.note = "изпратено към MT5 · очаква изпълнение";
    store.save();
    log("info", "trading", `MT5 ${action.toUpperCase()} ${symbol} ${verdict.lots} лота · SL ${s.sl} → опашка към EA`);
    emit();
    return record;
  }

  // Paper execution
  const position = {
    id: record.id,
    symbol,
    side: action,
    lots: verdict.lots,
    entry: price,
    sl: s.sl,
    tp: s.tp ?? null,
    risk: +(Math.abs(price - s.sl) * verdict.lots * vpp(a, symbol, price)).toFixed(2),
    strategy: s.strategy ?? null,
    timeframe: s.timeframe ?? null,
    source,
    openedAt: Date.now(),
  };
  a.positions.push(position);
  record.status = "executed";
  store.save();
  log("ok", "trading", `PAPER ${action.toUpperCase()} ${symbol} ${position.lots} лота @ ${price} · SL ${s.sl} · риск ${position.risk}`);
  bus.emit("trading.event", { kind: "open", title: `PAPER ${action.toUpperCase()} ${symbol} @ ${price}`, text: `${position.lots} лота · SL ${s.sl} · TP ${s.tp ?? "—"} · риск ${position.risk} ${cfg.accountCurrency} · ${s.strategy ?? "ръчно"}` });
  emit();
  return record;
}

// ── journal ──────────────────────────────────────────────────

export function updateTrade(tradeId, { notes, tags }) {
  const t = acct().trades.find((x) => x.id === tradeId);
  if (!t) throw new Error("Няма такава сделка.");
  if (notes !== undefined) t.notes = String(notes).slice(0, 2000);
  if (tags !== undefined) t.tags = (Array.isArray(tags) ? tags : String(tags).split(",")).map((x) => String(x).trim()).filter(Boolean).slice(0, 10);
  store.save();
  emit();
  return t;
}

export function journalStats(trades = acct().trades) {
  const cfg = getRiskConfig();
  const n = trades.length;
  const wins = trades.filter((t) => t.pnl > 0);
  const losses = trades.filter((t) => t.pnl < 0);
  const grossProfit = wins.reduce((s, t) => s + t.pnl, 0);
  const grossLoss = -losses.reduce((s, t) => s + t.pnl, 0);
  let equity = cfg.startingBalance, peak = equity, maxDd = 0, streak = 0, worstStreak = 0;
  for (const t of trades) {
    equity += t.pnl;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, peak - equity);
    streak = t.pnl < 0 ? streak + 1 : 0;
    worstStreak = Math.max(worstStreak, streak);
  }
  const group = (key) => {
    const out = {};
    for (const t of trades) {
      const k = t[key] || "—";
      out[k] ||= { trades: 0, pnl: 0, wins: 0 };
      out[k].trades++;
      out[k].pnl = +(out[k].pnl + t.pnl).toFixed(2);
      if (t.pnl > 0) out[k].wins++;
    }
    return out;
  };
  const rs = trades.filter((t) => t.r != null).map((t) => t.r);
  return {
    trades: n,
    wins: wins.length,
    losses: losses.length,
    winRate: n ? +((wins.length / n) * 100).toFixed(1) : 0,
    netPnl: +(grossProfit - grossLoss).toFixed(2),
    profitFactor: grossLoss ? +(grossProfit / grossLoss).toFixed(2) : wins.length ? null : 0,
    avgWin: wins.length ? +(grossProfit / wins.length).toFixed(2) : 0,
    avgLoss: losses.length ? +(grossLoss / losses.length).toFixed(2) : 0,
    expectancy: n ? +((grossProfit - grossLoss) / n).toFixed(2) : 0,
    avgR: rs.length ? +(rs.reduce((s, r) => s + r, 0) / rs.length).toFixed(2) : 0,
    maxDrawdown: +maxDd.toFixed(2),
    maxDrawdownPct: +((maxDd / cfg.startingBalance) * 100).toFixed(2),
    worstLosingStreak: worstStreak,
    bySymbol: group("symbol"),
    byStrategy: group("strategy"),
  };
}

/** New prop challenge: forget the end-of-day high and the day history on both venues (the day anchor is set again now). */
export function resetPropTracking() {
  const a = acct();
  Object.assign(a, { dayKey: null, dayOpenBalance: null, highEod: null, dayHistory: [] });
  store.save();
  resetMt5Tracking();
  rollDay(a);
  emit();
}

export function resetPaperAccount() {
  const cfg = getRiskConfig();
  const old = store.get();
  const mt5 = (list) => (list || []).filter((x) => x.venue === "mt5"); // the MT5 demo journal is a different account
  store.set({
    balance: cfg.startingBalance,
    dayKey: dayKey(),
    dayStartBalance: cfg.startingBalance,
    dayOpenBalance: cfg.startingBalance,
    highEod: cfg.startingBalance,
    dayHistory: [],
    positions: [],
    trades: mt5(old.trades),
    signals: (old.signals || []).filter((x) => x.status === "queued"), // still waiting for an answer from MT5
    prices: old.prices,
    equityHistory: [...mt5(old.equityHistory), { t: Date.now(), equity: cfg.startingBalance }],
  });
  log("info", "trading", `Paper акаунтът е нулиран на ${cfg.startingBalance} ${cfg.accountCurrency}.`);
  emit();
}

setInterval(() => {
  const a = acct();
  const before = a.dayKey;
  rollDay(a);
  if (a.dayKey !== before) emit();
}, 60_000).unref();

// ── MT5 bridge events ────────────────────────────────────────

const DEAL_REASON = { 0: "ръчно в MT5", 1: "ръчно (мобилен)", 2: "ръчно (уеб)", 3: "NEXORA / EA", 4: "stop loss", 5: "take profit", 6: "stop out" };

bus.on("mt5.result", ({ command, ok, message, fill }) => {
  const a = acct();
  const rec = command.signalId && a.signals.find((x) => x.id === command.signalId);
  if (command.type === "open") {
    if (rec) {
      rec.status = ok ? "executed" : "failed";
      rec.note = ok ? `MT5 изпълни ${fill.volume} лота @ ${fill.price}` : `MT5: ${message}`;
      if (ok) rec.lots = fill.volume;
    }
    bus.emit("trading.event", ok
      ? { kind: "open", title: `MT5 DEMO ${String(command.side).toUpperCase()} ${command.symbol} @ ${fill.price}`, text: `${fill.volume} лота · SL ${command.sl} · TP ${command.tp || "—"} · риск ≈ ${command.risk} · ${command.strategy ?? "ръчно"}` }
      : { kind: "reject", title: `MT5 отказа ${String(command.side).toUpperCase()} ${command.symbol}`, text: message });
  } else if (rec) {
    rec.status = ok ? "closed" : "failed";
    rec.note = `MT5: ${message}`;
  }
  store.save();
  emit();
});

bus.on("mt5.deal", ({ deal, meta, closedAt }) => {
  const a = acct();
  const pnl = +(deal.profit + deal.commission + deal.swap).toFixed(2);
  const trade = {
    id: `mt5-${deal.ticket}`,
    venue: "mt5",
    symbol: deal.nx,
    side: deal.type === "sell" ? "buy" : "sell", // the closing deal is opposite to the position
    lots: deal.volume,
    entry: meta?.entry ?? null,
    exit: deal.price,
    sl: meta?.sl ?? null,
    tp: meta?.tp ?? null,
    risk: meta?.risk ?? null,
    pnl,
    r: meta?.risk ? +(pnl / meta.risk).toFixed(2) : null,
    strategy: meta?.strategy ?? "NEXORA",
    timeframe: meta?.timeframe ?? null,
    source: meta?.source ?? "mt5",
    openedAt: meta?.openedAt ?? null,
    closedAt,
    reason: DEAL_REASON[deal.reason] ?? `причина ${deal.reason}`,
    notes: "",
    tags: [],
  };
  a.trades.push(trade);
  const snap = mt5Snapshot();
  if (snap) a.equityHistory.push({ t: Date.now(), venue: "mt5", equity: snap.equity });
  if (a.equityHistory.length > 2000) a.equityHistory.shift();
  store.save();
  const sign = pnl >= 0 ? "+" : "";
  log(pnl >= 0 ? "ok" : "warn", "mt5", `Затворена ${trade.side.toUpperCase()} ${trade.symbol} · ${sign}${pnl} (${trade.r ?? "—"}R) · ${trade.reason}`);
  bus.emit("trading.event", { kind: pnl >= 0 ? "win" : "loss", title: `MT5 ${trade.symbol} затворена · ${sign}${pnl}`, text: `${trade.side.toUpperCase()} ${trade.lots} лота · ${trade.entry ?? "?"} → ${trade.exit} · ${trade.r ?? "—"}R · ${trade.reason}` });
  emit();
});

// Every EA poll: feed MT5 quotes into the price table (also gives paper trading real prices) and refresh the UI.
let lastUiPush = 0;
bus.on("mt5.state", () => {
  for (const s of mt5Status().symbols) if (s.bid > 0 && s.ask > 0) updatePrice(s.nx, (s.bid + s.ask) / 2, "mt5", false);
  const now = Date.now();
  if (now - lastUiPush > 1500) {
    lastUiPush = now;
    emit();
  }
});

// Keep the dashboard honest when the EA goes quiet (no polls = no mt5.state events).
setInterval(() => {
  if (getRiskConfig().mode === "mt5demo") emit();
}, 3000).unref();
