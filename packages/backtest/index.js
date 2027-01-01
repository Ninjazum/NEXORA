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

/** Rule checker over a series resolver: every condition must hold on bar i. */
export function makeRuleChecker(series) {
  return (conds, i) =>
    conds.length > 0 &&
    conds.every(({ left, op, right }) => {
      const a = series(left), b = series(right);
      const [a0, a1, b0, b1] = [a[i - 1], a[i], b[i - 1], b[i]];
      if (![a1, b1].every(Number.isFinite)) return false;
      if (op === ">") return a1 > b1;
      if (op === "<") return a1 < b1;
      if (![a0, b0].every(Number.isFinite)) return false;
      return op === "crosses_above" ? a0 <= b0 && a1 > b1 : a0 >= b0 && a1 < b1;
    });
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
 * Bar-by-bar simulation on raw candles. Signals are evaluated on a closed bar and filled at the NEXT bar's
 * open (no look-ahead). If stop and target are both inside one bar, the stop is assumed first.
 * A bar that opens beyond the stop (a gap) fills at that worse open, not at the stop.
 * opts.from/opts.to limit where NEW trades may open (indicators still use the full history = realistic warm-up).
 * opts.tf enables the higher-timeframe filter (strategy.htf) and is the base timeframe of the candles.
 */
export function backtestCandles(candles, strategyInput, { from = 1, to = candles.length - 1, tf = null, startEquity = 1000 } = {}) {
  const strategy = StrategySchema.parse(strategyInput);
  if (!strategy.long.length && !strategy.short.length) throw new Error("Добави поне едно правило за вход.");
  const series = makeSeriesResolver(candles);
  const check = makeRuleChecker(series);
  const atrS = series(`atr:${strategy.atrPeriod}`);

  let htfOk = () => true;
  if (strategy.htf && tf && TF_MS[tf] && TF_MS[strategy.htf.tf] && TF_MS[strategy.htf.tf] > TF_MS[tf]) {
    const htfC = resample(candles, TF_MS[strategy.htf.tf]);
    const hCheck = makeRuleChecker(makeSeriesResolver(htfC));
    const map = htfIndexMap(candles, TF_MS[tf], htfC, TF_MS[strategy.htf.tf]);
    htfOk = (side, i) => {
      const j = map[i];
      if (j < 1) return false;
      const conds = side === "buy" ? strategy.htf.long : strategy.htf.short;
      return !conds.length || hCheck(conds, j);
    };
  }

  let equity = startEquity, peak = startEquity, maxDd = 0;
  const trades = [];
  const curve = [{ t: candles[Math.max(0, from)].t, equity }];
  let pos = null;

  const exit = (i, price, reason) => {
    const dir = pos.side === "buy" ? 1 : -1;
    const r = ((price - pos.entry) * dir) / pos.riskPerUnit - strategy.costR;
    const pnl = r * pos.riskAmount;
    equity += pnl;
    peak = Math.max(peak, equity);
    maxDd = Math.max(maxDd, (peak - equity) / peak);
    trades.push({ side: pos.side, entryTime: pos.t, exitTime: candles[i].t, entry: +pos.entry.toFixed(5), exit: +price.toFixed(5), r: +r.toFixed(3), pnlPct: +((pnl / (equity - pnl)) * 100).toFixed(2), bars: i - pos.i, reason });
    curve.push({ t: candles[i].t, equity: +equity.toFixed(2) });
    pos = null;
  };

  /** Close at the stop or the target when bar i reaches it. */
  const exitAtLevels = (i) => {
    const bar = candles[i], buy = pos.side === "buy";
    if (buy ? bar.l <= pos.sl : bar.h >= pos.sl) exit(i, buy ? Math.min(pos.sl, bar.o) : Math.max(pos.sl, bar.o), pos.trailed ? "trailing SL" : "SL");
    else if (buy ? bar.h >= pos.tp : bar.l <= pos.tp) exit(i, pos.tp, "TP");
    return !pos;
  };

  for (let i = 1; i < candles.length - 1; i++) {
    const bar = candles[i];
    if (pos) {
      if (exitAtLevels(i)) {
        // closed on this bar
      } else if (strategy.exitOnOpposite && check(pos.side === "buy" ? strategy.short : strategy.long, i)) exit(i + 1, candles[i + 1].o, "обратен сигнал");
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
      let side = check(strategy.long, i) ? "buy" : check(strategy.short, i) ? "sell" : null;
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
  if (pos && !exitAtLevels(candles.length - 1)) exit(candles.length - 1, candles.at(-1).c, "край на данните");

  const wins = trades.filter((t) => t.r > 0);
  const losses = trades.filter((t) => t.r <= 0);
  const gp = wins.reduce((s, t) => s + t.r, 0);
  const gl = -losses.reduce((s, t) => s + t.r, 0);
  const span = candles[Math.min(to, candles.length - 1)].t - candles[Math.max(0, from)].t;
  const years = span / (365.25 * 86400_000);
  const stats = {
    trades: trades.length,
    winRate: trades.length ? +((wins.length / trades.length) * 100).toFixed(1) : 0,
    netPct: +(((equity - startEquity) / startEquity) * 100).toFixed(2),
    profitFactor: gl ? +(gp / gl).toFixed(2) : wins.length ? null : 0,
    expectancyR: trades.length ? +((gp - gl) / trades.length).toFixed(3) : 0,
    totalR: +(gp - gl).toFixed(2),
    maxDrawdownPct: +(maxDd * 100).toFixed(2),
    avgBars: trades.length ? Math.round(trades.reduce((s, t) => s + t.bars, 0) / trades.length) : 0,
    longs: trades.filter((t) => t.side === "buy").length,
    shorts: trades.filter((t) => t.side === "sell").length,
    buyAndHoldPct: +(((candles.at(-1).c - candles[Math.max(0, from)].c) / candles[Math.max(0, from)].c) * 100).toFixed(2),
    years: +years.toFixed(3),
    rPerYear: years > 0 ? +((gp - gl) / years).toFixed(2) : 0,
  };
  return { strategy, stats, trades, curve };
}

