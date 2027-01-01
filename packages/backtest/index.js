import { z } from "zod";
import { makeSeriesResolver } from "./indicators.js";
export * from "./indicators.js";
// ── strategy model ───────────────────────────────────────────

const Condition = z.object({
  left: z.string().min(1),
  op: z.enum(["crosses_above", "crosses_below", ">", "<"]),
  right: z.string().min(1),
});

export const StrategySchema = z.object({
  name: z.string().min(1).max(60),
  description: z.string().max(400).optional().default(""),
  long: z.array(Condition).max(6),
  short: z.array(Condition).max(6),
  atrPeriod: z.number().int().min(2).max(200).default(14),
  slAtr: z.number().min(0.1).max(20),
  tpRR: z.number().min(0.2).max(20),
  riskPct: z.number().min(0.05).max(10),
  costR: z.number().min(0).max(1).default(0.05),
  exitOnOpposite: z.boolean().default(true),
  trailAtr: z.number().min(0).max(20).default(0), // 0 = no trailing stop
  htf: z
    .object({ tf: z.enum(["15m", "30m", "1h", "4h", "1d", "1w"]), long: z.array(Condition).max(4), short: z.array(Condition).max(4) })
    .nullable()
    .optional()
    .default(null), // multi-timeframe filter: entries only when the higher timeframe agrees
});

export const TEMPLATES = [
  {
    name: "EMA Trend Cross",
    description: "Влиза при пресичане на EMA 20 и EMA 50, филтрирано по EMA 200.",
    long: [{ left: "ema:20", op: "crosses_above", right: "ema:50" }, { left: "close", op: ">", right: "ema:200" }],
    short: [{ left: "ema:20", op: "crosses_below", right: "ema:50" }, { left: "close", op: "<", right: "ema:200" }],
    atrPeriod: 14, slAtr: 2, tpRR: 2, riskPct: 0.5, costR: 0.05, exitOnOpposite: true,
  },
  {
    name: "RSI Mean Reversion",
    description: "Купува препродадено (RSI под 30) в бичи тренд, продава препродадено в мечи.",
    long: [{ left: "rsi:14", op: "crosses_above", right: "30" }, { left: "close", op: ">", right: "sma:200" }],
    short: [{ left: "rsi:14", op: "crosses_below", right: "70" }, { left: "close", op: "<", right: "sma:200" }],
    atrPeriod: 14, slAtr: 1.5, tpRR: 1.5, riskPct: 0.5, costR: 0.05, exitOnOpposite: false,
  },
  {
    name: "Donchian Breakout",
    description: "Пробив на най-високото/най-ниското от последните 20 свещи.",
    long: [{ left: "close", op: ">", right: "highest:20" }],
    short: [{ left: "close", op: "<", right: "lowest:20" }],
    atrPeriod: 20, slAtr: 2, tpRR: 3, riskPct: 0.5, costR: 0.05, exitOnOpposite: true,
  },
];

// ── backtest engine ──────────────────────────────────────────

export const TF_MS = { "1m": 60e3, "5m": 300e3, "15m": 900e3, "30m": 1800e3, "1h": 3600e3, "4h": 14400e3, "1d": 86400e3, "1w": 604800e3 };

/** One condition on bar i: false while an indicator is still warming up. */
function holds(a, op, b, i) {
  const a1 = a[i], b1 = b[i];
  if (!Number.isFinite(a1) || !Number.isFinite(b1)) return false;
  if (op === ">") return a1 > b1;
  if (op === "<") return a1 < b1;
  const a0 = a[i - 1], b0 = b[i - 1];
  if (!Number.isFinite(a0) || !Number.isFinite(b0)) return false;
  return op === "crosses_above" ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1;
}

/** Rule checker over a series resolver: every condition must hold on bar i. */
export function makeRuleChecker(series) {
  return (conds, i) => conds.length > 0 && conds.every(({ left, op, right }) => holds(series(left), op, series(right), i));
}

/** Aggregate candles into a higher timeframe (bucket = tfMs). Weeks start on Monday, like exchange weekly bars. */
export function resample(candles, tfMs) {
  const out = [];
  const shift = tfMs === TF_MS["1w"] ? 4 * 86400e3 : 0; // 1 Jan 1970 was a Thursday
  for (const c of candles) {
    const b = Math.floor((c.t - shift) / tfMs) * tfMs + shift;
    const last = out.at(-1);
    if (last && last.t === b) {
      last.h = Math.max(last.h, c.h);
      last.l = Math.min(last.l, c.l);
      last.c = c.c;
      last.v += c.v || 0;
    } else out.push({ t: b, o: c.o, h: c.h, l: c.l, c: c.c, v: c.v || 0 });
  }
  return out;
}

/** For each base bar: index of the last CLOSED higher-timeframe bar (no look-ahead). */
function htfIndexMap(candles, baseMs, htf, htfMs) {
  const map = new Int32Array(candles.length).fill(-1);
  let j = -1;
  for (let i = 0; i < candles.length; i++) {
    const closeOfBase = candles[i].t + baseMs;
    while (j + 1 < htf.length && htf[j + 1].t + htfMs <= closeOfBase) j++;
    map[i] = j;
  }
  return map;
}

/**
 * Candles plus everything that can be reused between simulations on them: indicator series, rule signals and
 * higher-timeframe bars. Pass the result to backtestCandles instead of the candles when you test many variants.
 * The candles must not change afterwards.
 */
export function prepareCandles(candles) {
  const series = makeSeriesResolver(candles);
  const signals = new Map(), higher = new Map(), maps = new Map();
  const data = {
    candles,
    series,
    /** Uint8Array: 1 on every bar where all conditions hold. */
    signal(conds) {
      const key = JSON.stringify(conds.map((c) => [c.left, c.op, c.right]));
      let out = signals.get(key);
      if (!out) {
        out = new Uint8Array(candles.length);
        if (conds.length) {
          const parts = conds.map((c) => [series(c.left), c.op, series(c.right)]);
          for (let i = 1; i < out.length; i++) out[i] = parts.every(([a, op, b]) => holds(a, op, b, i)) ? 1 : 0;
        }
        signals.set(key, out);
      }
      return out;
    },
    /** Higher-timeframe data and, per base bar, the index of its last closed bar. */
    higher(baseMs, ms) {
      if (!higher.has(ms)) higher.set(ms, prepareCandles(resample(candles, ms)));
      const key = `${baseMs}|${ms}`;
      if (!maps.has(key)) maps.set(key, htfIndexMap(candles, baseMs, higher.get(ms).candles, ms));
      return { data: higher.get(ms), map: maps.get(key) };
    },
  };
  return data;
}

/**
 * Trading costs of one closed trade in price units: commission, half the spread and slippage on both fills (perSideBps),
 * plus financing for the time the position was held (carryBpsPerDay). 1 bp = 0.01 % of the price.
 */
export function tradeCost({ perSideBps = 0, carryBpsPerDay = 0 }, entry, exit, heldMs) {
  return ((entry + exit) * perSideBps + (entry * carryBpsPerDay * Math.max(0, heldMs)) / 86400e3) / 1e4;
}

/**
 * Bar-by-bar simulation on raw candles. Signals are evaluated on a closed bar and filled at the NEXT bar's
 * open (no look-ahead). If stop and target are both inside one bar, the stop is assumed first.
 * A bar that opens beyond the stop (a gap) fills at that worse open, not at the stop.
 * opts.from/opts.to limit where NEW trades may open (indicators still use the full history = realistic warm-up).
 * opts.end is the last bar the simulation may see (default: the last candle).
 * opts.tf enables the higher-timeframe filter (strategy.htf) and is the base timeframe of the candles.
 * opts.costs = { perSideBps, carryBpsPerDay } charges real prices instead of the flat strategy.costR. A tight stop then
 * costs more R than a wide one, as it does at a broker. The dearer of the two is used.
 */
export function backtestCandles(input, strategyInput, { end: endInput, from = 1, to, tf = null, startEquity = 1000, costs = null } = {}) {
  const strategy = StrategySchema.parse(strategyInput);
  if (!strategy.long.length && !strategy.short.length) throw new Error("Добави поне едно правило за вход.");
  const data = Array.isArray(input) ? prepareCandles(input) : input;
  const { candles } = data;
  const end = Math.min(endInput ?? candles.length - 1, candles.length - 1);
  to = Math.min(to ?? end, end);
  const longS = data.signal(strategy.long), shortS = data.signal(strategy.short);
  const atrS = data.series(`atr:${strategy.atrPeriod}`);

  let htfOk = () => true;
  if (strategy.htf && tf && TF_MS[tf] && TF_MS[strategy.htf.tf] && TF_MS[strategy.htf.tf] > TF_MS[tf]) {
    const h = data.higher(TF_MS[tf], TF_MS[strategy.htf.tf]);
    const hLong = strategy.htf.long.length ? h.data.signal(strategy.htf.long) : null;
    const hShort = strategy.htf.short.length ? h.data.signal(strategy.htf.short) : null;
    htfOk = (side, i) => {
      const j = h.map[i];
      if (j < 1) return false;
      const sig = side === "buy" ? hLong : hShort;
      return !sig || sig[j] === 1;
    };
  }

  let equity = startEquity, peak = startEquity, maxDd = 0, openDd = 0, costSum = 0;
  const trades = [];
  const curve = [{ t: candles[Math.max(0, from)].t, equity }];
  let pos = null;

  const exit = (i, price, reason) => {
    const dir = pos.side === "buy" ? 1 : -1;
    const cost = costs ? Math.max(strategy.costR, tradeCost(costs, pos.entry, price, candles[i].t - pos.t) / pos.riskPerUnit) : strategy.costR;
    const r = ((price - pos.entry) * dir) / pos.riskPerUnit - cost;
    const pnl = r * pos.riskAmount;
    costSum += cost;
    equity += pnl;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, (peak - equity) / peak);
    openDd = Math.max(openDd, maxDd);
    trades.push({ side: pos.side, entryTime: pos.t, exitTime: candles[i].t, entry: +pos.entry.toFixed(5), exit: +price.toFixed(5), r: +r.toFixed(3), pnlPct: +((pnl / (equity - pnl)) * 100).toFixed(2), bars: i - pos.i, reason });
    curve.push({ t: candles[i].t, equity: +equity.toFixed(2) });
    pos = null;
  };

  /** Close at the stop or the target when bar i reaches it. */
  const exitAtLevels = (i) => {
    const bar = candles[i], buy = pos.side === "buy";
    if (buy ? bar.l <= pos.sl : bar.h >= pos.sl) exit(i, buy ? Math.min(pos.sl, bar.o) : Math.max(pos.sl, bar.o), pos.trailed ? "trailing SL" : "SL");
    else if (buy ? bar.h >= pos.tp : bar.l <= pos.tp) exit(i, pos.tp, "TP");
    else {
      // the worst point of a bar the position survives: an open loss is a real drawdown too
      const open = equity + (((buy ? bar.l - pos.entry : pos.entry - bar.h) / pos.riskPerUnit) * pos.riskAmount);
      openDd = Math.max(openDd, (peak - open) / peak);
    }
    return !pos;
  };

  for (let i = 1; i < end; i++) {
    if (pos) {
      const bar = candles[i];
      if (exitAtLevels(i)) {
        // closed on this bar
      } else if (strategy.exitOnOpposite && (pos.side === "buy" ? shortS : longS)[i]) exit(i + 1, candles[i + 1].o, "обратен сигнал");
      else if (strategy.trailAtr > 0 && Number.isFinite(atrS[i])) {
        // trail at the bar close; only ever tightens, effective from the next bar
        const dir = pos.side === "buy" ? 1 : -1;
        const cand = bar.c - dir * atrS[i] * strategy.trailAtr;
        if ((dir === 1 && cand > pos.sl) || (dir === -1 && cand < pos.sl)) {
          pos.sl = cand;
          pos.trailed = true;
        }
      }
    }
    if (!pos && i >= from && i < to) {
      let side = longS[i] ? "buy" : shortS[i] ? "sell" : null;
      if (side && !htfOk(side, i)) side = null;
      if (side && Number.isFinite(atrS[i]) && atrS[i] > 0) {
        const entry = candles[i + 1].o;
        const dist = atrS[i] * strategy.slAtr;
        const dir = side === "buy" ? 1 : -1;
        pos = { side, i: i + 1, t: candles[i + 1].t, entry, riskPerUnit: dist, riskAmount: (equity * strategy.riskPct) / 100, sl: entry - dir * dist, tp: entry + dir * dist * strategy.tpRR };
      }
    }
  }
  // the last bar can still reach the stop or the target
  if (pos && !exitAtLevels(end)) exit(end, candles[end].c, "край на данните");

  const wins = trades.filter((t) => t.r > 0);
  const losses = trades.filter((t) => t.r <= 0);
  const gp = wins.reduce((s, t) => s + t.r, 0);
  const gl = -losses.reduce((s, t) => s + t.r, 0);
  const span = candles[to].t - candles[Math.max(0, from)].t;
  const years = span / (365.25 * 86400_000);
  const stats = {
    trades: trades.length,
    winRate: trades.length ? +((wins.length / trades.length) * 100).toFixed(1) : 0,
    netPct: +(((equity - startEquity) / startEquity) * 100).toFixed(2),
    profitFactor: gl ? +(gp / gl).toFixed(2) : wins.length ? null : 0,
    expectancyR: trades.length ? +((gp - gl) / trades.length).toFixed(3) : 0,
    totalR: +(gp - gl).toFixed(2),
    maxDrawdownPct: +(maxDd * 100).toFixed(2),
    openDrawdownPct: +(openDd * 100).toFixed(2), // including the open loss while a position is held
    avgCostR: trades.length ? +(costSum / trades.length).toFixed(3) : 0,
    avgBars: trades.length ? Math.round(trades.reduce((s, t) => s + t.bars, 0) / trades.length) : 0,
    longs: trades.filter((t) => t.side === "buy").length,
    shorts: trades.filter((t) => t.side === "sell").length,
    buyAndHoldPct: +(((candles[end].c - candles[Math.max(0, from)].c) / candles[Math.max(0, from)].c) * 100).toFixed(2),
    years: +years.toFixed(3),
    rPerYear: years > 0 ? +((gp - gl) / years).toFixed(2) : 0,
  };
  return { strategy, stats, trades, curve };
}

