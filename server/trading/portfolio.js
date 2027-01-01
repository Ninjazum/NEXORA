// Strategy Portfolio Manager + Strategy Health Monitor.
// Health: every deployed strategy's forward trades are compared with what its validation promised
// (out-of-sample expectancy, Monte Carlo 95 % drawdown, loss streak). A strategy that clearly under-delivers is paused by
// predefined rules — pausing only reduces risk, so it runs in every Autopilot mode.
// Portfolio: each strategy gets a share of the portfolio risk budget (Risk Manager › portfolio risk %). The share
// falls with poor health, high correlation with other strategies and a market regime that does not suit the strategy.
// The resulting multiplier is in [0, 1]: it can only SHRINK a position. Nothing here can raise a limit.
import { z } from "zod";
import { kvGet, kvSet, execLog } from "../core/db.js";
import { bus, log } from "../bus.js";
import { addTask, listTasks } from "../tasks.js";
import { venueTrades } from "./engine.js";
import { getRiskConfig } from "./risk.js";
import { deployments, pauseDeployment, lastScan } from "./runner.js";
import { symbolCurrencies } from "./calendar.js";

const Settings = z.object({
  autoPause: z.boolean(),
  minTrades: z.number().int().min(5).max(200), // forward trades before health can turn "degraded"
  maxLossStreak: z.number().int().min(3).max(50),
  ddVsMc: z.number().min(0.5).max(3), // pause when forward drawdown (R) > this × Monte Carlo 95 % drawdown
  degradeT: z.number().min(-5).max(-1), // pause when forward mean R is this many standard errors below the validated expectancy
  allocation: z.boolean(), // scale positions by the portfolio share
  adaptive: z.boolean(), // halve the share when the market regime does not suit the strategy
});
const DEFAULTS = { autoPause: true, minTrades: 15, maxLossStreak: 8, ddVsMc: 1, degradeT: -2.33, allocation: true, adaptive: true };
export const portfolioSettings = () => ({ ...DEFAULTS, ...kvGet("portfolio.settings", {}) });
export const setPortfolioSettings = (patch) => kvSet("portfolio.settings", Settings.parse({ ...portfolioSettings(), ...patch }));

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const sd = (xs) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
};
const r2 = (x) => (x == null || !Number.isFinite(x) ? null : +x.toFixed(2));

/** Strategy family from its rules (used for the regime fit). */
export function familyOf(s) {
  if (s.family) return s.family;
  const txt = JSON.stringify([s.long, s.short]);
  if (/highest|lowest/.test(txt)) return "breakout";
  if (/rsi:\d+"[^}]*crosses_(above|below)[^}]*"(1\d|2\d|3\d|[789]\d)"/.test(txt) && !/ema:|sma:/.test(txt)) return "meanrev";
  if (/rsi/.test(txt) && /ema:|sma:/.test(txt)) return "pullback";
  if (/(ema|sma):\d+"[^}]*crosses/.test(txt)) return "trend";
  return "other";
}
const FIT = {
  trend: { "възходящ тренд": 1, "низходящ тренд": 1, диапазон: 0.3, волатилен: 0.6, смесен: 0.7 },
  breakout: { "възходящ тренд": 0.9, "низходящ тренд": 0.9, диапазон: 0.4, волатилен: 0.8, смесен: 0.7 },
  pullback: { "възходящ тренд": 1, "низходящ тренд": 1, диапазон: 0.5, волатилен: 0.5, смесен: 0.7 },
  meanrev: { "възходящ тренд": 0.4, "низходящ тренд": 0.4, диапазон: 1, волатилен: 0.4, смесен: 0.8 },
  other: {},
};
/** 0..1: how well the current regime of the strategy's markets suits its family (null = no scanner data). */
export function regimeFit(s, scan = lastScan()) {
  const fam = familyOf(s);
  const vals = [];
  for (const sym of s.deployment?.symbols || []) {
    const row = scan?.rows?.find((r) => r.symbol === sym);
    const reg = row?.tfs?.[s.deployment.tf]?.regime ?? row?.tfs?.["4h"]?.regime;
    if (reg) vals.push(FIT[fam]?.[reg] ?? 0.7);
  }
  return vals.length ? { score: r2(mean(vals)), family: fam } : { score: null, family: fam };
}

/**
 * Losses in a row that mean trouble. A strategy that lets profits run loses often by design: with 35 % winners eight
 * losses in a row are ordinary. So the limit grows to the streak a healthy strategy reaches in 1 of 100 such periods.
 */
export function streakLimit(oos, trades, base) {
  const lose = 1 - (oos?.winRate ?? 100) / 100;
  if (!(oos?.trades >= 20) || !(lose > 0 && lose < 0.95)) return base;
  return Math.max(base, Math.ceil(Math.log(0.01 / Math.max(30, trades)) / Math.log(lose)));
}

/** Health of one deployment from its forward trades against its validation. */
export function strategyHealth(s, trades, S = portfolioSettings()) {
  const mine = trades.filter((t) => t.strategy === s.name && t.closedAt >= (s.deployment?.healthFrom ?? s.deployment?.startedAt ?? 0) && t.r != null).sort((a, b) => a.closedAt - b.closedAt);
  const rs = mine.map((t) => t.r);
  let cum = 0, peak = 0, ddR = 0, streak = 0, worst = 0;
  for (const r of rs) {
    cum += r;
    peak = Math.max(peak, cum);
    ddR = Math.max(ddR, peak - cum);
    streak = r < 0 ? streak + 1 : 0;
    worst = Math.max(worst, streak);
  }
  const expR = s.validation?.outOfSample?.expectancyR ?? s.holdout?.expR ?? null;
  const mcPct = s.validation?.monteCarlo?.drawdown?.p95 ?? null;
  const mcR = mcPct != null && s.riskPct > 0 ? mcPct / s.riskPct : null; // MC drawdown in R
  const se = rs.length >= 2 ? sd(rs) / Math.sqrt(rs.length) : null;
  const z = expR != null && se ? (mean(rs) - expR) / se : null;
  const reasons = [], watch = [];
  const maxStreak = streakLimit(s.validation?.outOfSample, rs.length, S.maxLossStreak);
  if (worst >= maxStreak) reasons.push(`${worst} загуби подред (лимит ${maxStreak})`);
  if (mcR != null && ddR > S.ddVsMc * mcR) reasons.push(`спад ${r2(ddR)}R > Monte Carlo 95% (${r2(mcR)}R)`);
  if (rs.length >= S.minTrades && z != null && z < S.degradeT) reasons.push(`средно ${r2(mean(rs))}R при очаквани ${expR}R (z ${r2(z)})`);
  if (!reasons.length) {
    if (rs.length >= 5 && expR != null && mean(rs) < expR * 0.5) watch.push(`средно ${r2(mean(rs))}R < половината от очакваното (${expR}R)`);
    if (worst >= Math.ceil(maxStreak * 0.7)) watch.push(`${worst} загуби подред`);
    if (mcR != null && ddR > 0.7 * mcR) watch.push(`спад ${r2(ddR)}R близо до Monte Carlo (${r2(mcR)}R)`);
  }
  const status = reasons.length ? "degraded" : rs.length < 5 ? "new" : watch.length ? "watch" : "healthy";
  return { status, trades: rs.length, sumR: r2(cum), avgR: rs.length ? r2(mean(rs)) : null, expR, ddR: r2(ddR), mcR: r2(mcR), streak, worstStreak: worst, z: r2(z), reasons, watch, daily: dailyR(mine) };
}
function dailyR(trades) {
  const d = {};
  for (const t of trades) {
    const k = new Date(t.closedAt).toISOString().slice(0, 10);
    d[k] = +((d[k] || 0) + t.r).toFixed(3);
  }
  return d;
}

/** Pearson correlation of two strategies' daily R over the days where either traded (0 on idle days). Null with < 8 days. */
export function correlation(a, b) {
  const days = [...new Set([...Object.keys(a), ...Object.keys(b)])];
  if (days.length < 8) return null;
  const x = days.map((d) => a[d] || 0), y = days.map((d) => b[d] || 0);
  const mx = mean(x), my = mean(y);
  let num = 0, dx = 0, dy = 0;
  for (let i = 0; i < days.length; i++) {
    num += (x[i] - mx) * (y[i] - my);
    dx += (x[i] - mx) ** 2;
    dy += (y[i] - my) ** 2;
  }
  return dx && dy ? r2(num / Math.sqrt(dx * dy)) : null;
}
/** Structural overlap when there is no trade history yet: same symbol = 1, a shared currency = 0.5. */
export function overlap(sa, sb) {
  let best = 0;
  for (const x of sa) {
    for (const y of sb) {
      if (x === y) return 1;
      const cx = symbolCurrencies(x), cy = symbolCurrencies(y);
      if (cx.some((c) => cy.includes(c) && c !== "USD") || (cx.includes("USD") && cy.includes("USD") && cx.length === 1 && cy.length === 1)) best = Math.max(best, 0.5);
    }
  }
  return best;
}

/**
 * Risk shares: health × regime fit / (1 + Σ positive correlations), normalised so the shares never add up to more
 * than 100 % of the portfolio budget. scale = share × N, capped at 1 (a strategy never risks more than the Risk Manager's
 * per-trade risk).
 */
export function allocate(items, S = portfolioSettings()) {
  const HEALTH = { healthy: 1, new: 0.75, watch: 0.5, degraded: 0 };
  const raw = items.map((it) => {
    if (it.paused) return 0;
    const fit = S.adaptive && it.fit?.score != null && it.fit.score < 0.5 ? 0.5 : 1;
    const corrSum = items.filter((o) => o.id !== it.id && !o.paused).reduce((a, o) => a + Math.max(0, it.corr[o.id] ?? 0), 0);
    return (HEALTH[it.health.status] ?? 0.5) * fit / (1 + corrSum);
  });
  const active = items.filter((it) => !it.paused).length || 1;
  // equal shares for a fully healthy, uncorrelated portfolio; anything less stays unallocated
  return items.map((it, i) => {
    const share = raw[i] / active;
    return { id: it.id, share: r2(share * 100), scale: S.allocation ? r2(Math.min(1, share * active)) : it.paused ? 0 : 1 };
  });
}

/** One pass: health of every deployment, auto-pause by policy, correlations, allocation, portfolio report. */
export function runPortfolio({ trigger = "schedule" } = {}) {
  const S = portfolioSettings();
  const trades = venueTrades();
  const deps = deployments();
  const scan = lastScan();
  const items = deps.map((s) => ({ id: s.id, name: s.name, version: s.version, symbols: s.deployment.symbols, tf: s.deployment.tf, paused: Boolean(s.deployment.paused), status: s.status, health: strategyHealth(s, trades, S), fit: regimeFit(s, scan) }));

  const paused = [];
  for (const it of items) {
    if (it.paused || it.health.status !== "degraded" || !S.autoPause) continue;
    pauseDeployment(it.id, true, { auto: true });
    it.paused = true;
    it.autoPaused = true;
    paused.push(it);
    const why = it.health.reasons.join("; ");
    log("warn", "bots", `Health Monitor: „${it.name}“ е на пауза — ${why}`);
    execLog("trading", "portfolio.pause", "done", `${it.name}: ${why}`);
    bus.emit("trading.event", { kind: "reject", title: `⏸ Стратегията „${it.name}“ е спряна`, text: why });
    const title = `Провери стратегията „${it.name}“ — спряна от Health Monitor`;
    if (!listTasks().some((t) => t.status !== "done" && t.title === title)) addTask({ title, dept: "trading", priority: "high", createdBy: "Health Monitor" });
  }

  // correlation: forward daily R when there is enough history, otherwise the structural overlap
  for (const a of items) {
    a.corr = {};
    for (const b of items) {
      if (a.id === b.id) continue;
      const c = correlation(a.health.daily, b.health.daily);
      a.corr[b.id] = c ?? overlap(a.symbols, b.symbols);
      a.corrSource ||= {};
      a.corrSource[b.id] = c == null ? "overlap" : "returns";
    }
  }
  const alloc = allocate(items, S);
  for (const it of items) Object.assign(it, alloc.find((x) => x.id === it.id));

  // portfolio report (forward trades of deployed strategies)
  const names = new Set(items.map((i) => i.name));
  const mine = trades.filter((t) => names.has(t.strategy) && t.r != null).sort((a, b) => a.closedAt - b.closedAt);
  let cum = 0, peak = 0, dd = 0;
  const curve = [];
  for (const t of mine) {
    cum += t.r;
    peak = Math.max(peak, cum);
    dd = Math.max(dd, peak - cum);
    curve.push({ t: t.closedAt, r: r2(cum) });
  }
  const wins = mine.filter((t) => t.r > 0).reduce((a, t) => a + t.r, 0), losses = -mine.filter((t) => t.r < 0).reduce((a, t) => a + t.r, 0);
  const bySymbol = {};
  for (const t of mine) bySymbol[t.symbol] = r2((bySymbol[t.symbol] || 0) + t.r);
  const cfg = getRiskConfig();
  const report = {
    at: Date.now(), trigger,
    budgetPct: cfg.maxPortfolioRiskPct, riskPerTradePct: cfg.riskPerTradePct,
    unallocatedPct: r2(Math.max(0, 100 - items.reduce((a, i) => a + (i.share || 0), 0))),
    trades: mine.length, sumR: r2(cum), maxDdR: r2(dd), pf: losses ? r2(wins / losses) : null, pnl: r2(mine.reduce((a, t) => a + (t.pnl || 0), 0)),
    bySymbol, curve: curve.slice(-200),
    items: items.map(({ health, ...it }) => ({ ...it, health: { ...health, daily: undefined } })),
    paused: paused.map((p) => p.name),
  };
  kvSet("portfolio.last", report);
  bus.emit("runner.changed");
  return { strategies: items.length, paused: paused.length };
}
export const portfolioReport = () => kvGet("portfolio.last", null);

/** Position multiplier for a strategy signal (0..1). Unknown strategy or allocation off → 1. */
export function riskScaleFor(strategyName) {
  const S = portfolioSettings();
  if (!S.allocation) return { scale: 1, detail: "разпределението е изключено" };
  const it = portfolioReport()?.items?.find((x) => x.name === strategyName);
  if (!it) return { scale: 1, detail: "още няма оценка на портфейла" };
  return { scale: it.scale ?? 1, detail: `дял ${it.share}% · риск ×${it.scale} · ${it.health.status}${it.fit?.score != null ? ` · режим ${Math.round(it.fit.score * 100)}%` : ""}` };
}
