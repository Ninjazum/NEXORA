// Autonomous Strategy Discovery — a continuous, budgeted research process:
//   generate (AI idea or a mutation of proven strategy families) → Strategy Lab on the RESEARCH part only
//   → test on an untouched HOLDOUT (the most recent data, never seen by optimisation or validation)
//   → significance test that gets STRICTER the more experiments were run on the same market (multiple-testing control)
//   → cost stress test (costs × stressCostX) and stability across three sub-periods of the holdout
//   → a LOCKED final test set ("vault") per market: the newest bars at the moment the market was first researched.
//     Research and holdout never see it; only strategies that passed everything else are checked on it, and every
//     look is counted (repeated looks wear the vault out — the UI says so and you can lock a new one).
//   → leaderboard, comparison with the strategies already trading → proposal for demo trading (approval in ASSISTED).
// Every experiment is recorded — also the rejected ones, because their number is what makes the bar stricter.
import crypto from "node:crypto";
import { z } from "zod";
import { db, uid, kvGet, kvSet, execLog } from "../core/db.js";
import { log, bus } from "../bus.js";
import { getCandles, sourceFor } from "./market-data.js";
import { saveStrategy, getStrategy, patchStrategy, deleteStrategy, listStrategies, backtestCandles, StrategySchema, TF_MS } from "./backtest.js";
import { validateStrategy, strategyFromAi, rng } from "./lab.js";

// ── settings ─────────────────────────────────────────────────
const Market = z.object({ symbol: z.string().regex(/^[A-Z0-9]{3,12}$/), tf: z.enum(["15m", "30m", "1h", "4h", "1d"]) });
const Settings = z.object({
  enabled: z.boolean(), // the schedule runs only when enabled (manual "run now" always works within the caps)
  markets: z.array(Market).min(1).max(12),
  generator: z.enum(["auto", "mutation", "ai"]), // auto = alternate AI and mutations when AI is available
  perRun: z.number().int().min(1).max(10),
  maxPerDay: z.number().int().min(1).max(100),
  maxPerMonth: z.number().int().min(1).max(2000),
  bars: z.number().int().min(1000).max(5000),
  holdoutPct: z.number().min(10).max(40),
  alpha: z.number().min(0.001).max(0.5), // family-wise false-discovery level for the holdout test
  minHoldoutTrades: z.number().int().min(5).max(500),
  minHoldoutPf: z.number().min(1).max(5),
  improveOverBestPct: z.number().min(0).max(200), // must beat the incumbent on the same market by this much
  vaultPct: z.number().min(10).max(30), // share of the data locked away as the final test set when a market is first used
  vaultMaxLooks: z.number().int().min(5).max(500), // after this many checks the vault counts as worn out
  stressCostX: z.number().min(1).max(10), // the holdout must stay profitable with the costs multiplied by this
  autoPropose: z.boolean(), // passing strategies are proposed for demo trading (approval or, in AUTONOMOUS, deployed)
});
const DEFAULTS = { enabled: false, markets: [{ symbol: "BTCUSD", tf: "1h" }], generator: "auto", perRun: 2, maxPerDay: 6, maxPerMonth: 120, bars: 4000, holdoutPct: 20, alpha: 0.05, minHoldoutTrades: 30, minHoldoutPf: 1.1, improveOverBestPct: 10, autoPropose: true, vaultPct: 15, vaultMaxLooks: 40, stressCostX: 3 };
export const discoverySettings = () => ({ ...DEFAULTS, ...kvGet("discovery.settings", {}) });
export function setDiscoverySettings(patch) {
  const next = Settings.parse({ ...discoverySettings(), ...patch, ...(patch.markets ? { markets: patch.markets.map((m) => ({ symbol: String(m.symbol).toUpperCase(), tf: m.tf })) } : {}) });
  return kvSet("discovery.settings", next);
}

// ── statistics ───────────────────────────────────────────────
/** Inverse standard normal CDF (Acklam's approximation, |error| < 1.2e-9). */
export function invNorm(p) {
  const a = [-39.69683028665376, 220.9460984245205, -275.9285104469687, 138.357751867269, -30.66479806614716, 2.506628277459239];
  const b = [-54.47609879822406, 161.5858368580409, -155.6989798598866, 66.80131188771972, -13.28068155288572];
  const c = [-0.007784894002430293, -0.3223964580411365, -2.400758277161838, -2.549732539343734, 4.374664141464968, 2.938163982698783];
  const d = [0.007784695709041462, 0.3224671290700398, 2.445134137142996, 3.754408661907416];
  const pl = 0.02425;
  if (p < pl) {
    const q = Math.sqrt(-2 * Math.log(p));
    return (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) / ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
  }
  if (p > 1 - pl) return -invNorm(1 - p);
  const q = p - 0.5, r = q * q;
  return ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) / (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
}

/** One-sided z a strategy's holdout t-statistic must reach after N experiments on that market (Bonferroni/Šidák). */
export function requiredT(experiments, alpha = 0.05) {
  const n = Math.max(1, experiments);
  const perTest = 1 - (1 - alpha) ** (1 / n); // Šidák
  return +invNorm(1 - perTest).toFixed(3);
}

/** t-statistic of the mean R per trade (is the average trade reliably above zero?). */
export function tStat(rs) {
  const n = rs.length;
  if (n < 2) return 0;
  const mean = rs.reduce((a, b) => a + b, 0) / n;
  const sd = Math.sqrt(rs.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1));
  return sd ? +((mean / sd) * Math.sqrt(n)).toFixed(3) : mean > 0 ? 99 : 0;
}

// ── generators ───────────────────────────────────────────────
const HTF = { "15m": "1h", "30m": "4h", "1h": "4h", "4h": "1d", "1d": "1w" };
const pick = (r, arr) => arr[Math.floor(r() * arr.length)];

/** A random, valid strategy from proven families (seeded → reproducible). */
export function mutateStrategy(seed, tf) {
  const r = rng(seed);
  const family = pick(r, ["trend", "breakout", "meanrev", "pullback"]);
  let long, short, name;
  if (family === "trend") {
    const ma = pick(r, ["ema", "sma"]);
    const fast = pick(r, [8, 10, 12, 20, 21]), slow = pick(r, [30, 40, 50, 55, 100]);
    long = [{ left: `${ma}:${fast}`, op: "crosses_above", right: `${ma}:${slow}` }];
    short = [{ left: `${ma}:${fast}`, op: "crosses_below", right: `${ma}:${slow}` }];
    name = `${ma.toUpperCase()} ${fast}/${slow}`;
  } else if (family === "breakout") {
    const n = pick(r, [10, 20, 30, 40, 55]);
    long = [{ left: "close", op: ">", right: `highest:${n}` }];
    short = [{ left: "close", op: "<", right: `lowest:${n}` }];
    name = `Breakout ${n}`;
  } else if (family === "meanrev") {
    const p = pick(r, [2, 3, 5, 7, 14]), lo = pick(r, [10, 15, 20, 25, 30]);
    long = [{ left: `rsi:${p}`, op: "crosses_above", right: String(lo) }];
    short = [{ left: `rsi:${p}`, op: "crosses_below", right: String(100 - lo) }];
    name = `RSI${p} ${lo}/${100 - lo}`;
  } else {
    const t = pick(r, [50, 100, 200]), p = pick(r, [5, 7, 14]), lvl = pick(r, [35, 40, 45]);
    long = [{ left: "close", op: ">", right: `ema:${t}` }, { left: `rsi:${p}`, op: "crosses_above", right: String(lvl) }];
    short = [{ left: "close", op: "<", right: `ema:${t}` }, { left: `rsi:${p}`, op: "crosses_below", right: String(100 - lvl) }];
    name = `Pullback EMA${t} RSI${p}`;
  }
  // optional filters
  if (family !== "pullback" && r() < 0.4) {
    const t = pick(r, [100, 200]);
    long.push({ left: "close", op: ">", right: `sma:${t}` });
    short.push({ left: "close", op: "<", right: `sma:${t}` });
    name += ` +SMA${t}`;
  }
  if ((family === "trend" || family === "breakout") && r() < 0.4) {
    const lvl = pick(r, [18, 20, 25]);
    long.push({ left: "adx:14", op: ">", right: String(lvl) });
    short.push({ left: "adx:14", op: ">", right: String(lvl) });
    name += ` ADX${lvl}`;
  }
  let htf = null;
  if (HTF[tf] && r() < 0.35) {
    const e = pick(r, [20, 50]);
    htf = { tf: HTF[tf], long: [{ left: "close", op: ">", right: `ema:${e}` }], short: [{ left: "close", op: "<", right: `ema:${e}` }] };
    name += ` ·${HTF[tf]}`;
  }
  const s = StrategySchema.parse({
    name: `MX ${name}`.slice(0, 50),
    description: `Автоматично генерирана (${family}) от Strategy Discovery.`,
    long, short,
    atrPeriod: pick(r, [14, 14, 20]),
    slAtr: pick(r, [1, 1.5, 2, 2.5, 3]),
    tpRR: pick(r, [1, 1.5, 2, 3, 4]),
    trailAtr: pick(r, [0, 0, 0, 1.5, 2.5]),
    riskPct: 0.5,
    costR: 0.05,
    exitOnOpposite: r() < 0.6,
    htf,
  });
  return { ...s, family };
}

const RULE_KEYS = ["long", "short", "atrPeriod", "slAtr", "tpRR", "trailAtr", "exitOnOpposite", "htf"];
const rulesHash = (s) => crypto.createHash("sha1").update(JSON.stringify(RULE_KEYS.map((k) => s[k] ?? null))).digest("hex").slice(0, 16);

// ── records ──────────────────────────────────────────────────
const parse = (r) => r && { ...r, rules: JSON.parse(r.rules), research: r.research ? JSON.parse(r.research) : null, holdout: r.holdout ? JSON.parse(r.holdout) : null, reasons: r.reasons ? JSON.parse(r.reasons) : [] };
export const listRuns = (limit = 100) => db.prepare("SELECT * FROM discovery_runs ORDER BY at DESC LIMIT ?").all(limit).map(parse);
const countSince = (ms, market = null) =>
  market
    ? db.prepare("SELECT COUNT(*) n FROM discovery_runs WHERE at >= ? AND symbol = ? AND tf = ?").get(ms, market.symbol, market.tf).n
    : db.prepare("SELECT COUNT(*) n FROM discovery_runs WHERE at >= ?").get(ms).n;
// LOCAL midnight / first of the month (new Date("YYYY-MM-DD") would be UTC midnight — in Bulgaria that put "today"
// in the future between 00:00 and 02:00/03:00, so the daily cap counted 0 and let extra experiments run)
const startOfDay = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};
const startOfMonth = () => {
  const d = new Date();
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
};
export function counters() {
  const S = discoverySettings();
  return { today: countSince(startOfDay()), month: countSince(startOfMonth()), maxPerDay: S.maxPerDay, maxPerMonth: S.maxPerMonth };
}

/** The best holdout score among strategies already trading (or approved) on this market. */
function incumbent(market) {
  let best = null;
  for (const s of listStrategies()) {
    if (!["forward", "approved"].includes(s.status) || !s.holdout) continue;
    if (s.holdout.symbol !== market.symbol || s.holdout.tf !== market.tf) continue;
    if (!best || s.holdout.t > best.t) best = { id: s.id, name: s.name, t: s.holdout.t };
  }
  return best;
}

// ── locked final test set ────────────────────────────────────
const vaults = () => kvGet("discovery.vaults", {});
const vkey = (m) => `${m.symbol}|${m.tf}`;
export function vaultState(market) {
  const v = vaults()[vkey(market)];
  if (!v) return null;
  return { ...v, bars: Math.max(0, Math.floor((Date.now() - v.from) / TF_MS[market.tf])), worn: v.looks >= discoverySettings().vaultMaxLooks };
}
export const listVaults = () => discoverySettings().markets.map((m) => ({ ...m, vault: vaultState(m) }));
/** Lock the vault of a market at the newest vaultPct % of these candles. */
export function lockVault(market, candles, reason = "първо изследване") {
  const S = discoverySettings();
  const at = candles[Math.floor(candles.length * (1 - S.vaultPct / 100))].t;
  const all = vaults();
  all[vkey(market)] = { from: at, lockedAt: Date.now(), looks: 0, reason };
  kvSet("discovery.vaults", all);
  log("info", "backtest", `Strategy Discovery: заключен финален тест за ${market.symbol} ${market.tf} от ${new Date(at).toISOString().slice(0, 16)} (${reason})`);
  return vaultState(market);
}
/** Forget the lock: the next run locks a new vault on the newest data (when the old one is worn out). */
export function resetVault(market) {
  const all = vaults();
  delete all[vkey(market)];
  kvSet("discovery.vaults", all);
}
function countLook(market) {
  const all = vaults();
  if (all[vkey(market)]) all[vkey(market)].looks++;
  kvSet("discovery.vaults", all);
}

/** The strategy with its costs multiplied: an edge that only exists with cheap fills is not an edge. */
export function stressed(st, stressX) {
  return { ...st, costR: +Math.min(1, Math.max(st.costR * stressX, st.costR + 0.1)).toFixed(3) };
}
/** Sum of R in three equal time slices of a period: a real edge should not live in one slice only. */
export function stability(trades, from, to) {
  const span = (to - from) / 3;
  const parts = [0, 1, 2].map((k) => trades.filter((t) => t.entryTime >= from + k * span && (k === 2 || t.entryTime < from + (k + 1) * span)));
  const sums = parts.map((x) => +x.reduce((a, t) => a + t.r, 0).toFixed(2));
  return { sums, positive: sums.filter((x) => x > 0).length, counts: parts.map((x) => x.length) };
}

// ── one experiment ───────────────────────────────────────────
async function experiment(market, allCandles, { generator, aiGenerate, seed }) {
  const S = discoverySettings();
  // research + holdout only ever see the bars BEFORE the locked vault
  const vault = vaultState(market) ?? lockVault(market, allCandles);
  const candles = allCandles.filter((c) => c.t < vault.from);
  const vaultStart = allCandles.findIndex((c) => c.t >= vault.from);
  if (candles.length < 1200) throw new Error(`преди заключения финален тест има само ${candles.length} свещи — нужни са поне 1200 (увеличи „свещи“)`);
  const n = candles.length;
  const split = Math.floor(n * (1 - S.holdoutPct / 100));
  const research = candles.slice(0, split);
  // the more experiments on this market (last 90 days), the stricter the holdout bar
  const tested = countSince(Date.now() - 90 * 86400_000, market) + 1;
  const need = requiredT(tested, S.alpha);

  // 1. generate
  let draft, gen = generator;
  if (gen === "ai") {
    try {
      const g = await aiGenerate({ market: market.symbol, tf: market.tf, style: pick(rng(seed), ["trend following", "breakout", "mean reversion", "momentum pullback"]), avoid: listStrategies().map((x) => x.name).slice(-40) });
      draft = { ...strategyFromAi({ ...g, riskPct: 0.5, costR: 0.05 }), name: `AI ${g.name}`.slice(0, 44), description: `${g.description} ${g.rationale}`.slice(0, 380) };
    } catch (err) {
      // AI unavailable (no credit, network, invalid draft): in "auto" mode research continues with a mutation
      if (discoverySettings().generator !== "auto") throw err;
      log("warn", "backtest", `Strategy Discovery: AI генераторът не отговори (${String(err.message).slice(0, 120)}) — ползвам мутация`);
      gen = "mutation";
      draft = mutateStrategy(seed, market.tf);
    }
  } else draft = mutateStrategy(seed, market.tf);
  const hash = rulesHash(draft);
  const runId = uid(10);
  const record = (verdict, extra) => {
    db.prepare("INSERT INTO discovery_runs (id, at, symbol, tf, generator, name, rules, rules_hash, strategy_id, version, verdict, research, holdout, score, reasons) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
      runId, Date.now(), market.symbol, market.tf, gen, draft.name, JSON.stringify(draft), hash, extra.strategyId ?? null, extra.version ?? null, verdict,
      extra.research ? JSON.stringify(extra.research) : null, extra.holdout ? JSON.stringify(extra.holdout) : null, extra.score ?? null, JSON.stringify(extra.reasons || []),
    );
    return { id: runId, market, name: draft.name, generator: gen, verdict, ...extra };
  };
  if (db.prepare("SELECT 1 FROM discovery_runs WHERE rules_hash = ? AND symbol = ? AND tf = ?").get(hash, market.symbol, market.tf)) return record("duplicate", { reasons: ["същите правила вече са тествани на този пазар"] });

  // 2. Strategy Lab on the research part only (optimisation + out-of-sample + walk-forward + Monte Carlo)
  const name = `${draft.name} #${runId.slice(0, 4)}`.slice(0, 60);
  const saved = saveStrategy({ ...draft, name }, null, { note: `Strategy Discovery (${gen}) · ${market.symbol} ${market.tf}`, source: "Discovery" });
  let rep;
  try {
    rep = await validateStrategy(saved.id, { candles: research, tf: market.tf, symbol: market.symbol, label: `${market.symbol} ${market.tf} · първите ${100 - S.holdoutPct}% (holdout скрит)` });
  } catch (err) {
    deleteStrategy(saved.id);
    return record("error", { reasons: [err.message] });
  }
  const research_ = { bars: research.length, passed: rep.passed, oos: rep.outOfSample ? { trades: rep.outOfSample.trades, expR: rep.outOfSample.expectancyR, pf: rep.outOfSample.profitFactor } : null, wfe: rep.walkForward?.wfe ?? null, failed: (rep.checks || []).filter((c) => !c.ok).map((c) => `${c.name}: ${c.value} (нужно ${c.need})`).concat(rep.failures || []) };
  if (!rep.passed) {
    deleteStrategy(saved.id); // keep the library clean — the rules stay in the experiment record
    return record("rejected-lab", { research: research_, reasons: research_.failed });
  }

  // 3. holdout: the validated (optimised) version on data nobody has seen
  const st = getStrategy(saved.id);
  const ho = backtestCandles(candles, StrategySchema.parse(st), { from: split, to: n - 1, tf: market.tf });
  const rs = ho.trades.map((t) => t.r);
  const t = tStat(rs);
  const holdout = { symbol: market.symbol, tf: market.tf, from: candles[split].t, to: candles[n - 1].t, bars: n - split, trades: ho.stats.trades, expR: ho.stats.expectancyR, pf: ho.stats.profitFactor, dd: ho.stats.maxDrawdownPct, winRate: ho.stats.winRate, t, need, tested };
  const strat = StrategySchema.parse(st);
  const hs = backtestCandles(candles, stressed(strat, S.stressCostX), { from: split, to: n - 1, tf: market.tf });
  holdout.stress = { x: S.stressCostX, costR: stressed(strat, S.stressCostX).costR, expR: hs.stats.expectancyR, pf: hs.stats.profitFactor };
  holdout.stability = stability(ho.trades, candles[split].t, candles[n - 1].t + 1);
  const reasons = [];
  if (ho.stats.trades < S.minHoldoutTrades) reasons.push(`holdout сделки ${ho.stats.trades} < ${S.minHoldoutTrades}`);
  if (!(hs.stats.expectancyR > 0)) reasons.push(`при ${S.stressCostX}× разходи очакването е ${hs.stats.expectancyR}R ≤ 0`);
  if (ho.stats.trades >= 9 && holdout.stability.positive < 2) reasons.push(`печалбата е само в ${holdout.stability.positive} от 3 периода на holdout (${holdout.stability.sums.join(" / ")}R)`);
  if (!(ho.stats.expectancyR > 0)) reasons.push(`holdout очакване ${ho.stats.expectancyR}R ≤ 0`);
  if ((ho.stats.profitFactor ?? 99) < S.minHoldoutPf) reasons.push(`holdout PF ${ho.stats.profitFactor} < ${S.minHoldoutPf}`);
  if (t < need) reasons.push(`t = ${t} < ${need} (нужно при ${tested} теста на този пазар)`);
  if (reasons.length) {
    deleteStrategy(saved.id);
    return record("rejected-holdout", { research: research_, holdout, score: t, reasons });
  }

  // 4. the locked final test (vault), with stressed costs. Every look is counted.
  if (vaultStart > 0 && allCandles.length - vaultStart >= 20) {
    countLook(market);
    const vb = backtestCandles(allCandles, stressed(strat, S.stressCostX), { from: vaultStart, to: allCandles.length - 1, tf: market.tf });
    const vs = vaultState(market);
    holdout.vault = { bars: allCandles.length - vaultStart, trades: vb.stats.trades, expR: vb.stats.expectancyR, pf: vb.stats.profitFactor, looks: vs.looks, worn: vs.worn };
    if (vb.stats.trades >= 5 && !(vb.stats.expectancyR > 0)) {
      deleteStrategy(saved.id);
      return record("rejected-vault", { research: research_, holdout, score: t, reasons: [`заключеният финален тест: ${vb.stats.trades} сделки, ${vb.stats.expectancyR}R при ${S.stressCostX}× разходи`] });
    }
    if (vb.stats.trades < 5) holdout.vault.note = "твърде малко сделки във финалния тест — още няма доказателство";
  }

  // 5. passed: keep it, compare with what already trades on this market, maybe propose for demo trading
  patchStrategy(st.id, { holdout, discovery: { runId, generator: gen, at: Date.now() } });
  const inc = incumbent(market);
  const better = !inc || t >= inc.t * (1 + S.improveOverBestPct / 100);
  const out = record("passed", { strategyId: st.id, version: st.version, research: research_, holdout, score: t, reasons: [better ? (inc ? `по-добра от „${inc.name}“ (t ${inc.t})` : "няма текуща стратегия на този пазар") : `не бие „${inc.name}“ (t ${inc.t}) с ${S.improveOverBestPct}%`], better });
  log("ok", "backtest", `Strategy Discovery: „${st.name}“ мина holdout на ${market.symbol} ${market.tf} (t ${t} ≥ ${need})`);
  bus.emit("commerce.event", { kind: "trading", title: `🧪 Нова устойчива стратегия: ${st.name}`, text: `${market.symbol} ${market.tf} · holdout ${ho.stats.trades} сделки, ${ho.stats.expectancyR}R, t ${t} (нужно ${need})${better ? "" : " — не бие текущата"}` });
  return out;
}

// ── a research run (scheduled job or "run now") ─────────────
/** propose(strategyId, market, run) is injected by the Autopilot (approval / autonomous deployment). */
export async function runDiscovery({ trigger = "schedule", aiGenerate = null, aiAvailable = () => false, propose = null, markets: only = null, perRun = null } = {}) {
  const S = discoverySettings();
  if (trigger === "schedule" && !S.enabled) return { skipped: "Strategy Discovery е изключен (Трейдинг › Откриване)" };
  const c = counters();
  // a mission may ask for fewer/more experiments per run and its own markets — the daily and monthly caps still hold
  const room = Math.min(perRun ?? S.perRun, S.maxPerDay - c.today, S.maxPerMonth - c.month);
  if (room <= 0) return { skipped: `лимит на експериментите: днес ${c.today}/${S.maxPerDay}, месец ${c.month}/${S.maxPerMonth}` };
  const markets = (only ?? S.markets).filter((m) => sourceFor(m.symbol));
  if (!markets.length) return { skipped: "няма пазар с източник на данни (крипто от Binance или MT5 с EA v1.1)" };
  const runs = [];
  const cache = new Map();
  const rot = kvGet("discovery.rotation", 0);
  for (let i = 0; i < room; i++) {
    const market = markets[(rot + i) % markets.length];
    const key = `${market.symbol}|${market.tf}`;
    try {
      // the research window (S.bars) plus everything in the locked vault
      const vs = vaultState(market);
      if (!cache.has(key)) cache.set(key, (await getCandles(market.symbol, market.tf, Math.min(8000, S.bars + (vs?.bars ?? 0) + 2), { purpose: "research" })).candles);
      const candles = cache.get(key);
      if (candles.length < 1200) {
        runs.push({ market, verdict: "error", reasons: [`само ${candles.length} свещи — нужни са поне 1200`] });
        continue;
      }
      const useAi = S.generator === "ai" || (S.generator === "auto" && aiAvailable() && (rot + i) % 2 === 0);
      if (S.generator === "ai" && !aiAvailable()) {
        runs.push({ market, verdict: "error", reasons: ["AI генераторът е избран, но AI е офлайн или бюджетът е изчерпан"] });
        break;
      }
      kvSet("discovery.progress", { at: Date.now(), i: i + 1, of: room, market, step: "тест" });
      const r = await experiment(market, candles, { generator: useAi ? "ai" : "mutation", aiGenerate, seed: Date.now() + i * 7919 });
      if (r.verdict === "passed" && r.better && S.autoPropose && propose) r.proposal = await propose(r.strategyId, market, r).catch((e) => ({ status: "error", reason: e.message }));
      runs.push(r);
    } catch (err) {
      runs.push({ market, verdict: "error", reasons: [err.message] });
    }
  }
  kvSet("discovery.rotation", rot + room);
  kvSet("discovery.progress", null);
  const passed = runs.filter((r) => r.verdict === "passed").length;
  execLog("trading", "discovery", "done", `Strategy Discovery: ${runs.length} експеримента, ${passed} минаха holdout`);
  bus.emit("runner.changed");
  return { experiments: runs.length, passed, runs: runs.map((r) => ({ name: r.name, market: r.market, verdict: r.verdict, reasons: r.reasons, proposal: r.proposal?.status })) };
}

/** Ranked list: every surviving discovered or validated strategy with its holdout and live (forward) evidence. */
export function leaderboard() {
  return listStrategies()
    .filter((s) => s.holdout && s.status !== "retired")
    .map((s) => ({ id: s.id, name: s.name, version: s.version, status: s.status, symbol: s.holdout.symbol, tf: s.holdout.tf, t: s.holdout.t, need: s.holdout.need, trades: s.holdout.trades, expR: s.holdout.expR, pf: s.holdout.pf, dd: s.holdout.dd, stressExpR: s.holdout.stress?.expR ?? null, vault: s.holdout.vault ?? null, generator: s.discovery?.generator ?? "—", deployed: Boolean(s.deployment && !s.deployment.paused), at: s.discovery?.at ?? null }))
    .sort((a, b) => b.t - a.t);
}

export const discoveryProgress = () => kvGet("discovery.progress", null);
export { TF_MS };
