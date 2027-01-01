// AI Strategy Laboratory: optimisation → out-of-sample → walk-forward → Monte Carlo → validation gate.
// Every step is deterministic (seeded) so a report can be reproduced. Optimisation only ever sees the
// in-sample part; the verdict comes from data the optimiser never saw.
import { kvGet, kvSet } from "../core/db.js";
import { log } from "../bus.js";
import { backtestCandles, StrategySchema, getStrategy, saveStrategy, patchStrategy, getDataset, datasetTf } from "./backtest.js";
import { getCandles } from "./market-data.js";

export const DEFAULT_CRITERIA = {
  minOosTrades: 30, // enough trades to mean anything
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

export function variant(base, { slAtr, tpRR, scale }) {
  const v = { ...base, slAtr, tpRR, long: scalePeriods(base.long, scale), short: scalePeriods(base.short, scale) };
  if (base.htf) v.htf = { ...base.htf };
  return v;
}

const GRID = { slAtr: [1, 1.5, 2, 2.5, 3], tpRR: [1, 1.5, 2, 3], scale: [0.75, 1, 1.25] };

/** Score used to rank parameter sets: expectancy × √trades, penalised by drawdown. Few trades = unusable. */
export function objective(stats, minTrades = 15) {
  if (stats.trades < minTrades) return -Infinity;
  return stats.expectancyR * Math.sqrt(stats.trades) - stats.maxDrawdownPct / 50;
}

export function optimize(candles, base, { from, to, tf }) {
  const rows = [];
  // cut the data here: a trade opened just before `to` must not be scored with prices after it
  const seen = candles.slice(0, to + 1);
  for (const slAtr of GRID.slAtr)
    for (const tpRR of GRID.tpRR)
      for (const scale of GRID.scale) {
        const s = variant(base, { slAtr, tpRR, scale });
        const r = backtestCandles(seen, s, { from, to, tf });
        rows.push({ params: { slAtr, tpRR, scale }, stats: r.stats, score: objective(r.stats) });
      }
  rows.sort((a, b) => b.score - a.score);
  return { best: rows[0], top: rows.slice(0, 10), tested: rows.length };
}

/** Anchored walk-forward: optimise on everything before a window, test on the window. */
export function walkForward(candles, base, { tf, folds = 4, warmup = 210 }) {
  const n = candles.length;
  const start = Math.min(warmup, Math.floor(n * 0.15));
  const seg = Math.floor((n - start) / (folds + 1));
  const out = [];
  const oosTrades = [];
  for (let k = 1; k <= folds; k++) {
    const isTo = start + seg * k;
    const oosTo = k === folds ? n - 1 : isTo + seg;
    const opt = optimize(candles, base, { from: start, to: isTo, tf });
    if (!Number.isFinite(opt.best.score)) {
      out.push({ fold: k, skipped: "твърде малко сделки в обучителния период" });
      continue;
    }
    const s = variant(base, opt.best.params);
    const oos = backtestCandles(candles, s, { from: isTo, to: oosTo, tf });
    oosTrades.push(...oos.trades);
    out.push({ fold: k, params: opt.best.params, is: { trades: opt.best.stats.trades, expR: opt.best.stats.expectancyR, rPerYear: opt.best.stats.rPerYear }, oos: { trades: oos.stats.trades, expR: oos.stats.expectancyR, pf: oos.stats.profitFactor, rPerYear: oos.stats.rPerYear, from: candles[isTo].t, to: candles[oosTo].t } });
  }
  const done = out.filter((f) => !f.skipped);
  const isAvg = done.length ? done.reduce((s, f) => s + f.is.rPerYear, 0) / done.length : 0;
  const oosAvg = done.length ? done.reduce((s, f) => s + f.oos.rPerYear, 0) / done.length : 0;
  return { folds: out, wfe: isAvg > 0 ? +(oosAvg / isAvg).toFixed(2) : 0, oosTrades: oosTrades.length, oosTotalR: +oosTrades.reduce((s, t) => s + t.r, 0).toFixed(2), trades: oosTrades };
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
  if (Array.isArray(src.candles)) return { candles: src.candles, tf: src.tf, label: src.label || `${src.symbol} ${src.tf} · изследователска част`, synthetic: Boolean(src.synthetic) };
  if (src.datasetId) {
    const d = getDataset(src.datasetId);
    return { candles: d.candles, tf: datasetTf(d), label: d.meta.name, synthetic: d.meta.source === "synthetic" };
  }
  const { candles, source } = await getCandles(src.symbol, src.tf, Math.min(5000, src.bars || 3000), { purpose: "research" });
  return { candles, tf: src.tf, label: `${src.symbol} ${src.tf} · ${source}`, synthetic: false };
}

export async function validateStrategy(strategyId, src) {
  const st = getStrategy(strategyId);
  if (!st) throw new Error("Няма такава стратегия.");
  const base = StrategySchema.parse(st);
  const { candles, tf, label, synthetic } = await loadCandles(src);
  if (candles.length < 600) throw new Error(`Нужни са поне 600 свещи за валидиране (има ${candles.length}).`);
  const C = getCriteria();
  const n = candles.length;
  const warm = Math.min(210, Math.floor(n * 0.1));
  const split = Math.floor(n * 0.7);

  const baseline = backtestCandles(candles, base, { from: warm, to: n - 1, tf }).stats;
  const opt = optimize(candles, base, { from: warm, to: split, tf });
  if (!Number.isFinite(opt.best.score)) {
    const report = { at: Date.now(), data: label, bars: n, synthetic, baseline, passed: false, failures: ["стратегията не генерира достатъчно сделки в обучителния период"], criteria: C };
    patchStrategy(strategyId, { status: "rejected", validation: { ...report, version: st.version } });
    return report;
  }
  const chosen = variant(base, opt.best.params);
  const inSample = backtestCandles(candles.slice(0, split + 1), chosen, { from: warm, to: split, tf }).stats;
  const oosRun = backtestCandles(candles, chosen, { from: split, to: n - 1, tf });
  const wf = walkForward(candles, base, { tf, warmup: warm });
  const mcTrades = [...oosRun.trades, ...wf.trades].map((t) => t.r);
  const mc = monteCarlo(mcTrades, chosen.riskPct, { seed: hash(`${strategyId}:${st.version}`) });

  const oos = oosRun.stats;
  const checks = [
    { name: "Сделки извън извадката", ok: oos.trades >= C.minOosTrades, value: oos.trades, need: `≥ ${C.minOosTrades}` },
    { name: "Profit factor (OOS)", ok: (oos.profitFactor ?? 99) >= C.minOosProfitFactor, value: oos.profitFactor ?? "∞", need: `≥ ${C.minOosProfitFactor}` },
    { name: "Очакване (OOS)", ok: oos.expectancyR >= C.minOosExpectancyR, value: `${oos.expectancyR}R`, need: `≥ ${C.minOosExpectancyR}R` },
    { name: "Walk-forward ефективност", ok: wf.wfe >= C.minWfe, value: wf.wfe, need: `≥ ${C.minWfe}` },
    { name: "Monte Carlo DD (95%)", ok: Boolean(mc) && mc.drawdown.p95 <= C.maxMcDrawdown95, value: mc ? `${mc.drawdown.p95}%` : "—", need: `≤ ${C.maxMcDrawdown95}%` },
    { name: "Вероятност за загуба", ok: Boolean(mc) && mc.probLoss <= C.maxMcProbLoss, value: mc ? `${(mc.probLoss * 100).toFixed(1)}%` : "—", need: `≤ ${C.maxMcProbLoss * 100}%` },
  ];
  if (synthetic) checks.push({ name: "Реални данни", ok: false, value: "синтетични", need: "реални свещи" });
  const passed = checks.every((c) => c.ok);

  // The optimised parameters are what was validated → they become a new version of the strategy.
  const changed = JSON.stringify(opt.best.params) !== JSON.stringify({ slAtr: base.slAtr, tpRR: base.tpRR, scale: 1 });
  let saved = st;
  if (changed) saved = saveStrategy({ ...chosen, name: st.name, description: st.description }, null, { note: `оптимизирана от Lab (SL ${opt.best.params.slAtr}×ATR, TP ${opt.best.params.tpRR}R, периоди ×${opt.best.params.scale})`, source: "Lab" });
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
    split: candles[split].t,
    baseline,
    optimization: { tested: opt.tested, best: opt.best.params, top: opt.top.map((r) => ({ params: r.params, trades: r.stats.trades, expR: r.stats.expectancyR, pf: r.stats.profitFactor, dd: r.stats.maxDrawdownPct })) },
    inSample,
    outOfSample: oos,
    oosCurve: oosRun.curve,
    walkForward: { wfe: wf.wfe, folds: wf.folds, oosTrades: wf.oosTrades, oosTotalR: wf.oosTotalR },
    monteCarlo: mc,
    checks,
    passed,
    criteria: C,
  };
  patchStrategy(saved.id, { status: passed ? "validated" : "rejected", validation: report });
  log(passed ? "ok" : "warn", "backtest", `Lab: ${st.name} v${saved.version} — ${passed ? "ВАЛИДИРАНА" : "отхвърлена"} (OOS ${oos.trades} сделки, ${oos.expectancyR}R, WFE ${wf.wfe})`);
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
