// AI Strategy Laboratory: optimisation → out-of-sample → walk-forward → Monte Carlo → validation gate.
// Every step is deterministic (seeded) so a report can be reproduced. Optimisation only ever sees the
// in-sample part; the verdict comes from data the optimiser never saw.
import { kvGet, kvSet } from "../core/db.js";
import { log } from "../bus.js";
import { backtestCandles, prepareCandles, StrategySchema, getStrategy, saveStrategy, patchStrategy, getDataset, datasetTf } from "./backtest.js";
import { getCandles } from "./market-data.js";
import { costModel } from "./costs.js";

/** Candles to ask for when the caller does not say: several market regimes, not only the last months. */
export const RESEARCH_BARS = { "15m": 12000, "30m": 12000, "1h": 12000, "4h": 8000, "1d": 3000 };
export const MAX_RESEARCH_BARS = 12000;

export const DEFAULT_CRITERIA = {
  minOosTrades: 30, // walk-forward trades: enough to mean anything
  minWfT: 1.5, // t-statistic of the walk-forward trades: the average is not just luck
  minOosProfitFactor: 1.15,
  minOosExpectancyR: 0.05,
  minWfe: 0.4, // walk-forward efficiency: out-of-sample R/yr ÷ in-sample R/yr
  maxMcDrawdown95: 25, // % at the strategy's own risk per trade
  maxMcProbLoss: 0.3, // share of Monte Carlo paths that end below the start
  minForwardTrades: 20,
};
export const getCriteria = () => ({ ...DEFAULT_CRITERIA, ...kvGet("lab.criteria", {}) });
export function setCriteria(patch) {
  const c = getCriteria();
  for (const k of Object.keys(DEFAULT_CRITERIA)) if (patch[k] !== undefined && Number.isFinite(Number(patch[k]))) c[k] = Number(patch[k]);
  kvSet("lab.criteria", c);
  return c;
}

// ── helpers ──────────────────────────────────────────────────

/** Deterministic PRNG (mulberry32). */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const hash = (s) => [...String(s)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

/** Scale every indicator period in the rules (ema:20 → ema:25 at 1.25). Thresholds and ATR stay. */
function scalePeriods(conds, k) {
  return conds.map((c) => {
    const f = (ref) => String(ref).replace(/^(ema|sma|rsi|highest|lowest|adx):(\d+)$/i, (_, n, p) => `${n}:${Math.max(2, Math.round(Number(p) * k))}`);
    return { ...c, left: f(c.left), right: f(c.right) };
  });
}

/** The base rules with other exits and indicator periods. */
export function variant(base, { slAtr, tpRR, trailAtr = base.trailAtr, scale }) {
  const v = { ...base, slAtr, tpRR, trailAtr, long: scalePeriods(base.long, scale), short: scalePeriods(base.short, scale) };
  if (base.htf) v.htf = { ...base.htf };
  return v;
}

// Two exits take a fixed profit; two let the trade run behind a wide trailing stop (the far target is only a backstop).
// Stops tighter than 1.5 ATR are not tried: real costs take too large a part of such a small risk.
const GRID = {
  slAtr: [1.5, 2, 3],
  exit: [{ tpRR: 1.5, trailAtr: 0 }, { tpRR: 3, trailAtr: 0 }, { tpRR: 20, trailAtr: 3 }, { tpRR: 20, trailAtr: 5 }],
  scale: [0.75, 1, 1.25],
};

/** Score used to rank parameter sets: expectancy × √trades, penalised by drawdown. Few trades = unusable. */
export function objective(stats, minTrades = 15) {
  if (stats.trades < minTrades) return -Infinity;
  return stats.expectancyR * Math.sqrt(stats.trades) - stats.maxDrawdownPct / 50;
}

/**
 * Try every parameter set on bars from…to. A set is ranked by the average score of itself and its direct neighbours:
 * a single lucky peak between bad neighbours is noise, a broad plateau is more likely to hold on new data.
 */
export function optimize(input, base, { from, to, tf, costs = null }) {
  const data = Array.isArray(input) ? prepareCandles(input) : input;
  const rows = [];
  for (let a = 0; a < GRID.slAtr.length; a++)
    for (let b = 0; b < GRID.exit.length; b++)
      for (let c = 0; c < GRID.scale.length; c++) {
        const params = { slAtr: GRID.slAtr[a], ...GRID.exit[b], scale: GRID.scale[c] };
        // end: a trade opened just before `to` must not be scored with prices after it
        const { stats } = backtestCandles(data, variant(base, params), { from, to, end: to, tf, costs });
        rows.push({ at: [a, b, c], params, stats, raw: objective(stats) });
      }
  for (const r of rows) {
    const near = rows.filter((q) => q.at.reduce((d, x, k) => d + Math.abs(x - r.at[k]), 0) <= 1);
    r.score = Number.isFinite(r.raw) ? near.reduce((sum, q) => sum + (Number.isFinite(q.raw) ? q.raw : -1), 0) / near.length : -Infinity;
  }
  rows.sort((x, y) => y.score - x.score);
  const out = rows.map(({ params, stats, score }) => ({ params, stats, score }));
  return { best: out[0], top: out.slice(0, 10), tested: out.length };
}

/** Anchored walk-forward: optimise on everything before a window, test on the window. */
export function walkForward(input, base, { tf, folds = 4, warmup = 210, costs = null }) {
  const data = Array.isArray(input) ? prepareCandles(input) : input;
  const { candles } = data;
  const n = candles.length;
  const start = Math.min(warmup, Math.floor(n * 0.15));
  const seg = Math.floor((n - start) / (folds + 1));
  const out = [];
  const oosTrades = [];
  for (let k = 1; k <= folds; k++) {
    const isTo = start + seg * k;
    const oosTo = k === folds ? n - 1 : isTo + seg;
    const opt = optimize(data, base, { from: start, to: isTo, tf, costs });
    if (!Number.isFinite(opt.best.score)) {
      out.push({ fold: k, skipped: "твърде малко сделки в обучителния период" });
      continue;
    }
    const s = variant(base, opt.best.params);
    const oos = backtestCandles(data, s, { from: isTo, to: oosTo, tf, costs });
    oosTrades.push(...oos.trades);
    out.push({ fold: k, params: opt.best.params, is: { trades: opt.best.stats.trades, expR: opt.best.stats.expectancyR, rPerYear: opt.best.stats.rPerYear }, oos: { trades: oos.stats.trades, expR: oos.stats.expectancyR, pf: oos.stats.profitFactor, rPerYear: oos.stats.rPerYear, from: candles[isTo].t, to: candles[oosTo].t } });
  }
  const done = out.filter((f) => !f.skipped);
  const isAvg = done.length ? done.reduce((s, f) => s + f.is.rPerYear, 0) / done.length : 0;
  const oosAvg = done.length ? done.reduce((s, f) => s + f.oos.rPerYear, 0) / done.length : 0;
  const total = oosTrades.reduce((s, t) => s + t.r, 0);
  return { folds: out, wfe: isAvg > 0 ? +(oosAvg / isAvg).toFixed(2) : 0, oosTrades: oosTrades.length, oosTotalR: +total.toFixed(2), oosExpR: oosTrades.length ? +(total / oosTrades.length).toFixed(3) : 0, t: tStat(oosTrades.map((t) => t.r)), trades: oosTrades };
}

/** t-statistic of the mean R per trade (is the average trade reliably above zero?). */
export function tStat(rs) {
  const n = rs.length;
  if (n < 2) return 0;
  const mean = rs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  return sd ? +((mean / sd) * Math.sqrt(n)).toFixed(3) : mean > 0 ? 99 : 0;
}

/** Bootstrap the trade sequence: how bad can drawdown get, how likely is a losing period. */
export function monteCarlo(tradesR, riskPct, { runs = 1000, seed = 1 } = {}) {
  if (tradesR.length < 5) return null;
  const rand = rng(seed);
  const dds = [], finals = [];
  for (let r = 0; r < runs; r++) {
    let eq = 1, peak = 1, dd = 0;
    for (let i = 0; i < tradesR.length; i++) {
      const R = tradesR[Math.floor(rand() * tradesR.length)];
      eq *= 1 + (R * riskPct) / 100;
      peak = Math.max(peak, eq);
      dd = Math.max(dd, (peak - eq) / peak);
    }
    dds.push(dd * 100);
    finals.push((eq - 1) * 100);
  }
  const pct = (arr, p) => {
    const s = [...arr].sort((a, b) => a - b);
    return +s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))].toFixed(2);
  };
  return {
    runs,
    trades: tradesR.length,
    drawdown: { p50: pct(dds, 50), p95: pct(dds, 95), p99: pct(dds, 99) },
    returnPct: { p5: pct(finals, 5), p50: pct(finals, 50), p95: pct(finals, 95) },
    probLoss: +(finals.filter((f) => f < 0).length / runs).toFixed(3),
    histogram: (() => {
      const b = new Array(20).fill(0);
      const lo = Math.min(...finals), hi = Math.max(...finals);
      for (const f of finals) b[Math.min(19, Math.floor(((f - lo) / (hi - lo || 1)) * 20))]++;
      return { lo: +lo.toFixed(1), hi: +hi.toFixed(1), bins: b };
    })(),
  };
}

// ── full validation of a stored strategy ────────────────────

async function loadCandles(src) {
  // Strategy Discovery passes the research part only — the holdout is never loaded here
  if (Array.isArray(src.candles)) return { candles: src.candles, tf: src.tf, label: src.label || `${src.symbol} ${src.tf} · изследователска част`, symbol: src.symbol, synthetic: Boolean(src.synthetic) };
  if (src.datasetId) {
    const d = getDataset(src.datasetId);
    return { candles: d.candles, tf: datasetTf(d), label: d.meta.name, symbol: d.meta.symbol, synthetic: d.meta.source === "synthetic" };
  }
  const { candles, source } = await getCandles(src.symbol, src.tf, Math.min(MAX_RESEARCH_BARS, src.bars || RESEARCH_BARS[src.tf] || 3000), { purpose: "research" });
  return { candles, tf: src.tf, label: `${src.symbol} ${src.tf} · ${source}`, symbol: src.symbol, synthetic: false };
}

/**
 * The whole test of a set of rules on one candle series, without touching any stored strategy:
 * optimisation on the first 70 %, the last 30 % untouched, walk-forward, Monte Carlo and the pass/fail checks.
 */
export function evaluateRules(candles, base, { tf, costs = null, criteria = getCriteria(), seed = 1 } = {}) {
  const C = criteria;
  const data = prepareCandles(candles);
  const n = candles.length;
  const warm = Math.min(210, Math.floor(n * 0.1));
  const split = Math.floor(n * 0.7);
  const baseline = backtestCandles(data, base, { from: warm, to: n - 1, tf, costs }).stats;
  const opt = optimize(data, base, { from: warm, to: split, tf, costs });
  if (!Number.isFinite(opt.best.score)) return { baseline, passed: false, failures: ["стратегията не генерира достатъчно сделки в обучителния период"] };
  const chosen = variant(base, opt.best.params);
  const inSample = backtestCandles(data, chosen, { from: warm, to: split, end: split, tf, costs }).stats;
  const oosRun = backtestCandles(data, chosen, { from: split, to: n - 1, tf, costs });
  const wf = walkForward(data, base, { tf, warmup: warm, costs });
  // walk-forward already covers the last 30 %: adding those trades again would only look like more evidence
  const mc = monteCarlo(wf.trades.map((t) => t.r), chosen.riskPct, { seed });
  const oos = oosRun.stats;
  const checks = [
    { name: "Сделки извън извадката", ok: wf.oosTrades >= C.minOosTrades, value: wf.oosTrades, need: `≥ ${C.minOosTrades}` },
    { name: "Сигурност на предимството (t)", ok: wf.t >= C.minWfT, value: wf.t, need: `≥ ${C.minWfT}` },
    { name: "Profit factor (OOS)", ok: oos.trades > 0 && (oos.profitFactor ?? 99) >= C.minOosProfitFactor, value: oos.profitFactor ?? "∞", need: `≥ ${C.minOosProfitFactor}` },
    { name: "Очакване (OOS)", ok: oos.expectancyR >= C.minOosExpectancyR, value: `${oos.expectancyR}R`, need: `≥ ${C.minOosExpectancyR}R` },
    { name: "Walk-forward ефективност", ok: wf.wfe >= C.minWfe, value: wf.wfe, need: `≥ ${C.minWfe}` },
    { name: "Monte Carlo DD (95%)", ok: Boolean(mc) && mc.drawdown.p95 <= C.maxMcDrawdown95, value: mc ? `${mc.drawdown.p95}%` : "—", need: `≤ ${C.maxMcDrawdown95}%` },
    { name: "Вероятност за загуба", ok: Boolean(mc) && mc.probLoss <= C.maxMcProbLoss, value: mc ? `${(mc.probLoss * 100).toFixed(1)}%` : "—", need: `≤ ${C.maxMcProbLoss * 100}%` },
  ];
  return { baseline, opt, chosen, inSample, oosRun, wf, mc, checks, passed: checks.every((c) => c.ok), split };
}

export async function validateStrategy(strategyId, src) {
  const st = getStrategy(strategyId);
  if (!st) throw new Error("Няма такава стратегия.");
  const base = StrategySchema.parse(st);
  const { candles, tf, label, symbol, synthetic } = await loadCandles(src);
  if (candles.length < 600) throw new Error(`Нужни са поне 600 свещи за валидиране (има ${candles.length}).`);
  const C = getCriteria();
  const n = candles.length;
  const costs = costModel(symbol);
  const ev = evaluateRules(candles, base, { tf, costs, criteria: C, seed: hash(`${strategyId}:${st.version}`) });
  if (ev.failures) {
    const report = { at: Date.now(), data: label, bars: n, synthetic, costs, baseline: ev.baseline, passed: false, failures: ev.failures, criteria: C };
    patchStrategy(strategyId, { status: "rejected", validation: { ...report, version: st.version } });
    return report;
  }
  const { opt, chosen, oosRun, wf, checks } = ev;
  const oos = oosRun.stats;
  if (synthetic) checks.push({ name: "Реални данни", ok: false, value: "синтетични", need: "реални свещи" });
  const passed = checks.every((c) => c.ok);

  // The optimised parameters are what was validated → they become a new version of the strategy.
  const P = opt.best.params;
  const changed = P.slAtr !== base.slAtr || P.tpRR !== base.tpRR || P.trailAtr !== base.trailAtr || P.scale !== 1;
  let saved = st;
  if (changed) saved = saveStrategy({ ...chosen, name: st.name, description: st.description }, null, { note: `оптимизирана от Lab (SL ${P.slAtr}×ATR, TP ${P.tpRR}R, ${P.trailAtr ? `trailing ${P.trailAtr}×ATR, ` : ""}периоди ×${P.scale})`, source: "Lab" });
  const report = {
    at: Date.now(),
    version: saved.version,
    data: label,
    tf,
    symbol: src.symbol ?? null,
    bars: n,
    from: candles[0].t,
    to: candles.at(-1).t,
    synthetic,
    costs,
    split: candles[ev.split].t,
    baseline: ev.baseline,
    optimization: { tested: opt.tested, best: P, top: opt.top.map((r) => ({ params: r.params, trades: r.stats.trades, expR: r.stats.expectancyR, pf: r.stats.profitFactor, dd: r.stats.maxDrawdownPct })) },
    inSample: ev.inSample,
    outOfSample: oos,
    oosCurve: oosRun.curve,
    walkForward: { wfe: wf.wfe, t: wf.t, folds: wf.folds, oosTrades: wf.oosTrades, oosTotalR: wf.oosTotalR, oosExpR: wf.oosExpR },
    monteCarlo: ev.mc,
    checks,
    passed,
    criteria: C,
  };
  patchStrategy(saved.id, { status: passed ? "validated" : "rejected", validation: report });
  log(passed ? "ok" : "warn", "backtest", `Lab: ${st.name} v${saved.version} — ${passed ? "ВАЛИДИРАНА" : "отхвърлена"} (walk-forward ${wf.oosTrades} сделки, ${wf.oosExpR}R, t ${wf.t})`);
  return report;
}

// ── AI strategy generator ────────────────────────────────────

export function strategyFromAi(gen) {
  // the AI's draft must parse as a normal strategy and only use indicators NEXORA knows
  const s = StrategySchema.parse({ ...gen, riskPct: Math.min(1, gen.riskPct ?? 0.5), costR: gen.costR ?? 0.05, htf: gen.htf ?? null });
  const OK = /^(close|open|high|low|-?\d+(\.\d+)?|(ema|sma|rsi|atr|adx|highest|lowest):\d{1,3})$/i;
  for (const c of [...s.long, ...s.short, ...(s.htf ? [...s.htf.long, ...s.htf.short] : [])]) {
    if (!OK.test(c.left) || !OK.test(c.right)) throw new Error(`AI използва непознат индикатор: ${c.left} / ${c.right}`);
  }
  return s;
}
