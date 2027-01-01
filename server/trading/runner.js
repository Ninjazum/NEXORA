// Strategy Runner: turns validated strategies into autonomous signal generators.
//  • scans every deployed strategy on its symbols/timeframe on each closed bar (no TradingView needed)
//  • multi-timeframe filter, exits on the opposite signal, ATR trailing stops
//  • each bar can fire at most once (persistent idempotency key) — restarts never duplicate a signal
//  • every signal goes through the normal pipeline: Autopilot mode → risk engine → paper / MT5 demo
//  • forward-test statistics per deployment and position reconciliation against the broker
import { kvGet, kvSet, claimOnce, finishOnce, releaseOnce, execLog } from "../core/db.js";
import { bus, log } from "../bus.js";
import { addTask, listTasks } from "../tasks.js";
import { getCandles, sourceFor } from "./market-data.js";
import { makeSeriesResolver, adx, atr as atrSeries, ema } from "./indicators.js";
import { listStrategies, getStrategy, patchStrategy, setStrategyEnabled, makeRuleChecker, StrategySchema, TF_MS } from "./backtest.js";
import { handleSignal, tradingState, venueTrades, journalStats, updatePositionSl, paperPositions, applyPaperBars } from "./engine.js";
import { getRiskConfig } from "./risk.js";
import { mt5Status, queueModify } from "./mt5.js";
import { getCriteria } from "./lab.js";

const SOURCE = "strategy";

// ── deployments ──────────────────────────────────────────────

/** Start forward testing a validated strategy on demo (paper or MT5 demo — whatever the risk manager's mode is). */
export function deployStrategy(id, { symbols, tf }) {
  const s = getStrategy(id);
  if (!s) throw new Error("Няма такава стратегия.");
  if (!["validated", "forward", "approved"].includes(s.status)) throw new Error("Само валидирани стратегии могат да търгуват — първо мини Strategy Lab.");
  if (!TF_MS[tf]) throw new Error("Невалиден таймфрейм.");
  const tested = s.validation?.version === s.version ? s.validation : null;
  if (tested?.tf && tested.tf !== tf) throw new Error(`Валидирана е на ${tested.tf}, не на ${tf}. Валидирай я на ${tf} или избери ${tested.tf}.`);
  const syms = [...new Set((symbols || []).map((x) => String(x).toUpperCase().trim()).filter(Boolean))].slice(0, 12);
  if (!syms.length) throw new Error("Избери поне един символ.");
  const allowed = getRiskConfig().allowedSymbols;
  const blocked = syms.filter((x) => !allowed.includes(x));
  if (blocked.length) throw new Error(`Не са в разрешените символи на Risk Manager: ${blocked.join(", ")}`);
  setStrategyEnabled(id, true);
  const deployment = { symbols: syms, tf, version: s.version, startedAt: s.deployment?.version === s.version ? s.deployment.startedAt : Date.now(), paused: false, lastRun: null, lastSignals: [], ...(s.deployment?.version === s.version ? health(s.deployment) : {}) };
  const out = patchStrategy(id, { deployment, status: s.status === "approved" ? "approved" : "forward" });
  const untested = tested?.symbol ? syms.filter((x) => x !== tested.symbol) : [];
  if (untested.length) log("warn", "bots", `Runner: ${s.name} е валидирана само на ${tested.symbol}, не и на ${untested.join(", ")}`);
  log("ok", "bots", `Runner: ${s.name} v${s.version} търгува ${syms.join(", ")} на ${tf} (forward test)`);
  return out;
}

/** After an automatic pause the Health Monitor judges only the trades since you resumed; otherwise it would pause again at once. */
const health = (d) => (d.autoPaused ? { autoPaused: false, healthFrom: Date.now() } : d.healthFrom ? { healthFrom: d.healthFrom } : {});

export function pauseDeployment(id, paused, { auto = false } = {}) {
  const s = getStrategy(id);
  if (!s?.deployment) throw new Error("Стратегията не е пусната.");
  patchStrategy(id, { deployment: { ...s.deployment, paused: Boolean(paused), ...(paused ? (auto ? { autoPaused: true } : {}) : health(s.deployment)) } });
  setStrategyEnabled(id, !paused);
  log("info", "bots", `Runner: ${s.name} ${paused ? "на пауза" : "продължава"}`);
}

export function retireStrategy(id) {
  const s = getStrategy(id);
  setStrategyEnabled(id, false);
  patchStrategy(id, { status: "retired", deployment: s?.deployment ? { ...s.deployment, paused: true } : null });
}

/** Promote after a successful forward test — still demo only; live trading stays blocked. */
export function approveStrategy(id) {
  const f = forwardStats(getStrategy(id));
  if (!f?.eligible) throw new Error(`Forward тестът още не е готов: ${f?.reason ?? "няма данни"}`);
  return patchStrategy(id, { status: "approved", approvedAt: Date.now() });
}

export const deployments = () => listStrategies().filter((s) => s.deployment && s.status !== "retired");

// ── forward test statistics ──────────────────────────────────

export function forwardStats(s) {
  if (!s?.deployment) return null;
  const C = getCriteria();
  const trades = venueTrades().filter((t) => t.strategy === s.name && t.closedAt >= s.deployment.startedAt);
  const st = journalStats(trades);
  const oosExp = s.validation?.outOfSample?.expectancyR ?? null;
  const ddLimit = s.validation?.monteCarlo?.drawdown?.p95 ?? null;
  let reason = null;
  if (st.trades < C.minForwardTrades) reason = `${st.trades}/${C.minForwardTrades} сделки`;
  else if (oosExp != null && st.avgR < oosExp * 0.5) reason = `средно ${st.avgR}R < половината от OOS (${oosExp}R)`;
  else if (ddLimit != null && st.maxDrawdownPct > ddLimit) reason = `drawdown ${st.maxDrawdownPct}% > Monte Carlo 95% (${ddLimit}%)`;
  return { ...st, since: s.deployment.startedAt, expected: { expR: oosExp, mcDd95: ddLimit }, eligible: !reason, reason };
}

// ── the runner ───────────────────────────────────────────────

function closedIndex(candles) {
  return candles.length - 1; // market-data already removed the forming bar
}

/** Enough bars for the longest indicator to settle, so the live signal equals the one in the backtest. */
function warmupBars(...rules) {
  const longest = Math.max(0, ...rules.flat().flatMap((c) => [c.left, c.right]).map((ref) => Number(String(ref).split(":")[1]) || 0));
  return Math.max(400, Math.min(990, longest * 4));
}

async function evaluate(s, symbol) {
  const strat = StrategySchema.parse(s);
  const { candles } = await getCandles(symbol, s.deployment.tf, warmupBars(strat.long, strat.short));
  const i = closedIndex(candles);
  const bar = candles[i];
  const series = makeSeriesResolver(candles);
  const check = makeRuleChecker(series);
  let side = check(strat.long, i) ? "buy" : check(strat.short, i) ? "sell" : null;
  let htfNote = null;
  if (side && strat.htf) {
    const h = await getCandles(symbol, strat.htf.tf, warmupBars(strat.htf.long, strat.htf.short));
    const hc = makeRuleChecker(makeSeriesResolver(h.candles));
    const conds = side === "buy" ? strat.htf.long : strat.htf.short;
    if (conds.length && !hc(conds, h.candles.length - 1)) {
      htfNote = `${strat.htf.tf} филтърът не потвърждава ${side}`;
      side = null;
    }
  }
  const a = series(`atr:${strat.atrPeriod}`)[i];
  return { strat, candles, i, bar, side, atr: a, htfNote };
}

async function runOne(s, symbol, out) {
  const ev = await evaluate(s, symbol);
  const { strat, bar, side, atr: a } = ev;
  const positions = tradingState().account.positions.filter((p) => p.symbol === symbol && p.strategy === s.name);
  // exit on the opposite signal
  if (positions.length && strat.exitOnOpposite) {
    const opposite = positions[0].side === "buy" ? strat.short : strat.long;
    const ck = makeRuleChecker(makeSeriesResolver(ev.candles));
    if (ck(opposite, ev.i)) {
      const key = `runner:${s.id}:v${s.version}:${symbol}:${s.deployment.tf}:${bar.t}:exit`;
      if (claimOnce(key).claimed) {
        const r = await handleSignal({ symbol, action: "close", price: bar.c, strategy: s.name }, SOURCE).catch((e) => ({ status: "error", note: e.message }));
        // an exit that did not go through (MT5 offline) is tried again on the next pass
        if (["closed", "queued", "ignored"].includes(r.status)) finishOnce(key, true, r.status);
        else releaseOnce(key);
        out.push({ symbol, action: "exit", status: r.status });
      }
    }
  }
  if (!side || positions.length || !(a > 0)) {
    if (ev.htfNote) out.push({ symbol, action: "filtered", note: ev.htfNote });
    return;
  }
  // one signal per strategy version, symbol and bar — survives restarts
  const key = `runner:${s.id}:v${s.version}:${symbol}:${s.deployment.tf}:${bar.t}`;
  if (!claimOnce(key).claimed) return;
  const dir = side === "buy" ? 1 : -1;
  const entry = bar.c;
  const dist = a * strat.slAtr;
  const digits = entry > 1000 ? 2 : entry > 10 ? 3 : 5;
  const signal = { symbol, action: side, price: entry, sl: +(entry - dir * dist).toFixed(digits), tp: +(entry + dir * dist * strat.tpRR).toFixed(digits), strategy: s.name, timeframe: s.deployment.tf, comment: `NEXORA runner v${s.version}` };
  const r = await handleSignal(signal, SOURCE).catch((e) => ({ status: "error", note: e.message }));
  finishOnce(key, true, { status: r.status });
  out.push({ symbol, action: side, price: entry, status: r.status, note: r.note });
  execLog("trading", "runner.signal", r.status, `${s.name} v${s.version}: ${side.toUpperCase()} ${symbol} @ ${entry} → ${r.status}${r.note ? ` (${r.note})` : ""}`);
}

/** One pass over every active deployment (called by the scheduled job every minute). */
export async function runnerTick() {
  const result = [];
  await watchPaperPositions();
  for (const s of deployments()) {
    if (s.deployment.paused) continue;
    if (s.deployment.version !== s.version) {
      // rules changed after deployment → must be re-validated before trading again
      pauseDeployment(s.id, true);
      log("warn", "bots", `Runner: ${s.name} е на пауза — правилата са променени след валидирането`);
      continue;
    }
    const out = [];
    for (const symbol of s.deployment.symbols) {
      try {
        await runOne(s, symbol, out);
      } catch (err) {
        out.push({ symbol, action: "error", note: err.message });
      }
    }
    const fresh = getStrategy(s.id);
    patchStrategy(s.id, { deployment: { ...fresh.deployment, lastRun: Date.now(), lastSignals: [...out.filter((o) => o.action !== "filtered"), ...(fresh.deployment.lastSignals || [])].slice(0, 30), lastErrors: out.filter((o) => o.action === "error") } });
    result.push({ strategy: s.name, out });
  }
  await trailStops().catch((e) => log("warn", "bots", `trailing: ${e.message}`));
  bus.emit("runner.changed");
  return result;
}

// ── trailing stops ───────────────────────────────────────────

/**
 * Stops and targets of the paper account. Without a broker nothing else watches them, so every pass replays the candles
 * closed since the last one: 1-minute candles normally, larger ones after a long stop of the program.
 */
async function watchPaperPositions() {
  const since = new Map(); // symbol → the oldest moment not checked yet
  for (const p of paperPositions()) since.set(p.symbol, Math.min(since.get(p.symbol) ?? Infinity, p.checkedTo ?? p.openedAt));
  for (const [symbol, from] of since) {
    if (sourceFor(symbol) !== "binance") continue; // MT5 quotes arrive every second and are checked there
    const need = (tf) => Math.ceil((Date.now() - from) / TF_MS[tf]) + 2;
    const tf = ["1m", "15m", "1h"].find((k) => need(k) <= 990) ?? "1d";
    try {
      const { candles } = await getCandles(symbol, tf, Math.max(60, Math.min(990, need(tf))));
      applyPaperBars(symbol, candles, TF_MS[tf]);
    } catch (err) {
      log("warn", "bots", `Paper позиции ${symbol}: ${err.message}`);
    }
  }
}

async function trailStops() {
  const byName = new Map(deployments().map((s) => [s.name, s]));
  for (const p of tradingState().account.positions) {
    const s = byName.get(p.strategy);
    if (!s || !(s.trailAtr > 0) || !p.sl) continue;
    let candles;
    try {
      ({ candles } = await getCandles(p.symbol, s.deployment.tf, 200));
    } catch (err) {
      log("warn", "bots", `trailing ${p.symbol}: ${err.message}`); // the other positions still get theirs
      continue;
    }
    const i = candles.length - 1;
    const a = atrSeries(candles, s.atrPeriod)[i];
    if (!(a > 0)) continue;
    const dir = p.side === "buy" ? 1 : -1;
    const cand = candles[i].c - dir * a * s.trailAtr;
    const better = dir === 1 ? cand > p.sl + a * 0.1 : cand < p.sl - a * 0.1; // ignore tiny moves
    const beyondPrice = dir === 1 ? cand >= p.price : cand <= p.price;
    if (!better || beyondPrice) continue;
    const digits = p.entry > 1000 ? 2 : p.entry > 10 ? 3 : 5;
    const sl = +cand.toFixed(digits);
    if (p.venue === "mt5") queueModify({ ticket: p.ticket, sl, tp: p.tp || 0, symbol: p.symbol });
    else updatePositionSl(p.id, sl);
    execLog("trading", "trailing", "done", `${p.symbol} ${p.side} SL ${p.sl} → ${sl} (${s.name})`);
  }
}

// ── reconciliation ───────────────────────────────────────────

/** Compare what NEXORA expects with what the broker reports; create tasks for anything that needs a human. */
export function reconcile() {
  const issues = [];
  const st = tradingState();
  const m = mt5Status();
  const deployed = new Map(deployments().map((s) => [s.name, s]));
  for (const p of st.account.positions) {
    if (!p.sl) issues.push({ level: "alert", text: `${p.symbol} ${p.side} ${p.lots} лота #${p.ticket ?? p.id} е БЕЗ stop loss` });
    if (p.strategy && deployed.get(p.strategy)?.deployment?.paused) issues.push({ level: "warn", text: `${p.symbol}: позиция на стратегия „${p.strategy}“, която е на пауза` });
  }
  if (st.venue === "mt5" && m.connected) {
    const nexora = m.positions.filter((p) => p.magic === m.magic);
    const pending = m.commands.filter((c) => c.status === "sent" && Date.now() - c.sentAt > 60_000);
    for (const c of pending) issues.push({ level: "warn", text: `MT5 команда ${c.type} ${c.symbol || c.ticket} без отговор над минута` });
    const manual = m.positions.length - nexora.length;
    if (manual > 0) issues.push({ level: "info", text: `${manual} ръчни позиции в MT5 (броят се в риска)` });
  }
  if (st.venue === "mt5" && !m.connected && st.account.positions.length) issues.push({ level: "alert", text: "MT5 мостът е офлайн, а има отворени позиции — проверявай ги в терминала" });
  const prev = kvGet("reconcile.last", { issues: [] });
  const report = { at: Date.now(), venue: st.venue, positions: st.account.positions.length, issues };
  kvSet("reconcile.last", report);
  const open = new Set(listTasks().filter((t) => t.status !== "done").map((t) => t.title));
  for (const i of issues.filter((x) => x.level === "alert")) {
    const title = `Trading: ${i.text}`;
    if (!open.has(title) && !prev.issues.some((p) => p.text === i.text)) addTask({ title, dept: "trading", priority: "high", createdBy: "Reconciliation" });
  }
  return report;
}
export const lastReconcile = () => kvGet("reconcile.last", null);

// ── market scanner & regime ──────────────────────────────────

export function regimeOf(candles) {
  const n = candles.length - 1;
  const closes = candles.map((c) => c.c);
  const e20 = ema(closes, 20)[n], e50 = ema(closes, 50)[n], e200 = ema(closes, 200)[n];
  const ax = adx(candles, 14)[n];
  const at = atrSeries(candles, 14);
  const atrPct = (at[n] / closes[n]) * 100;
  const recent = at.slice(-100).filter(Number.isFinite).map((v, k) => (v / closes[closes.length - 100 + k]) * 100).sort((a, b) => a - b);
  const median = recent[Math.floor(recent.length / 2)] || atrPct;
  const dir = e20 > e50 && (!Number.isFinite(e200) || closes[n] > e200) ? 1 : e20 < e50 && (!Number.isFinite(e200) || closes[n] < e200) ? -1 : 0;
  let regime = "смесен";
  if (atrPct > median * 1.8) regime = "волатилен";
  else if (ax >= 25 && dir === 1) regime = "възходящ тренд";
  else if (ax >= 25 && dir === -1) regime = "низходящ тренд";
  else if (ax < 20) regime = "диапазон";
  return { regime, dir, adx: +ax?.toFixed(1), atrPct: +atrPct.toFixed(3), volRatio: +(atrPct / median).toFixed(2), last: closes[n], t: candles[n].t };
}

export async function scanMarkets({ symbols = null, tfs = ["1h", "4h", "1d"] } = {}) {
  const list = symbols || getRiskConfig().allowedSymbols;
  const strategies = listStrategies().filter((s) => ["validated", "forward", "approved"].includes(s.status));
  const rows = [];
  for (const symbol of list) {
    const row = { symbol, source: sourceFor(symbol), tfs: {}, signals: [] };
    if (!row.source) {
      row.error = "няма източник на данни";
      rows.push(row);
      continue;
    }
    for (const tf of tfs) {
      try {
        const { candles } = await getCandles(symbol, tf, 300);
        row.tfs[tf] = regimeOf(candles);
        const ck = makeRuleChecker(makeSeriesResolver(candles));
        for (const s of strategies) {
          const st = StrategySchema.parse(s);
          const side = ck(st.long, candles.length - 1) ? "buy" : ck(st.short, candles.length - 1) ? "sell" : null;
          if (side) row.signals.push({ strategy: s.name, tf, side });
        }
      } catch (err) {
        row.tfs[tf] = { error: err.message };
      }
    }
    const dirs = Object.values(row.tfs).map((x) => x.dir ?? 0);
    row.alignment = dirs.reduce((a, b) => a + b, 0); // +3 = all timeframes up, -3 = all down
    rows.push(row);
  }
  const snap = { at: Date.now(), tfs, rows };
  kvSet("scanner.last", snap);
  bus.emit("runner.changed");
  return snap;
}
export const lastScan = () => kvGet("scanner.last", null);
