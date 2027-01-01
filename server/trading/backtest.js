import crypto from "node:crypto";
import { jsonFile } from "../jsonfile.js";
import { ema, rsi, atr } from "./indicators.js";
import { checkCandles } from "./data-quality.js";
import { costModel } from "./costs.js";
import { StrategySchema, TF_MS, backtestCandles } from "../../packages/backtest/index.js";
export * from "../../packages/backtest/index.js";

// ── market data ──────────────────────────────────────────────

const datasets = new Map(); // id → { meta, candles }
const saved = jsonFile("datasets.json", { items: [] }); // keeps CSV uploads across restarts
for (const d of saved.get().items) datasets.set(d.meta.id, d);

function addDataset(meta, candles) {
  if (candles.length < 50) throw new Error(`Твърде малко свещи (${candles.length}). Нужни са поне 50.`);
  candles.sort((a, b) => a.t - b.t);
  const full = {
    ...meta,
    id: meta.id || crypto.randomUUID().slice(0, 8),
    bars: candles.length,
    from: candles[0].t,
    to: candles.at(-1).t,
    createdAt: Date.now(),
  };
  const entry = { meta: full, candles };
  datasets.set(full.id, entry);
  while (datasets.size > 12) datasets.delete(datasets.keys().next().value);
  if (meta.source === "csv") {
    saved.get().items = [...saved.get().items.filter((d) => d.meta.id !== full.id), entry].slice(-4);
    saved.save();
  }
  return full;
}

export const listDatasets = () => [...datasets.values()].map((d) => d.meta).reverse();
export function getDataset(id) {
  const d = datasets.get(id);
  if (!d) throw new Error("Данните не са намерени — зареди ги отново.");
  return d;
}

/** Timeframe of a dataset. A CSV carries no label, so it is read from the usual distance between its candles. */
export function datasetTf({ meta, candles }) {
  if (TF_MS[meta.interval]) return meta.interval;
  const gaps = candles.slice(1).map((c, i) => c.t - candles[i].t).sort((a, b) => a - b);
  const usual = gaps[Math.floor(gaps.length / 2)];
  return Object.keys(TF_MS).find((k) => TF_MS[k] === usual) ?? null;
}

/** Time of a CSV row in ms. Text without a time zone is read as UTC, so the result does not depend on this computer. */
function csvTime(text) {
  if (/^\d{9,10}$/.test(text)) return Number(text) * 1000;
  if (/^\d{12,13}$/.test(text)) return Number(text);
  const m = text.match(/^(\d{4})[-./](\d{1,2})[-./](\d{1,2})(?:[T ]+(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?)?$/);
  return m ? Date.UTC(+m[1], m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0)) : Date.parse(text);
}

const BINANCE_INTERVALS = ["1m", "5m", "15m", "30m", "1h", "4h", "1d", "1w"];

/** Public crypto candles from Binance (no API key). Up to 3000 bars. */
export async function loadBinance({ symbol = "BTCUSDT", interval = "1h", bars = 1000 }) {
  symbol = String(symbol).toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!BINANCE_INTERVALS.includes(interval)) throw new Error(`Интервал: ${BINANCE_INTERVALS.join(", ")}`);
  bars = Math.max(100, Math.min(3000, Number(bars) || 1000));
  let candles = [];
  let endTime;
  while (candles.length < bars) {
    const limit = Math.min(1000, bars - candles.length);
    const url = `https://api.binance.com/api/v3/klines?symbol=${symbol}&interval=${interval}&limit=${limit}${endTime ? `&endTime=${endTime}` : ""}`;
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) throw new Error(`Binance ${res.status}: ${(await res.text()).slice(0, 120)}`);
    const rows = await res.json();
    if (!rows.length) break;
    candles = rows.map((r) => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] })).concat(candles);
    endTime = rows[0][0] - 1;
    if (rows.length < limit) break;
  }
  return addDataset({ name: `${symbol} · ${interval}`, symbol, interval, source: "binance" }, candles);
}

/** CSV with columns time/date, open, high, low, close[, volume] — e.g. a TradingView or a MetaTrader 5 export (separate date and time). */
export function loadCsv({ name = "CSV", csv }) {
  const lines = String(csv || "").trim().split(/\r?\n/);
  if (lines.length < 2) throw new Error("Празен CSV.");
  const sep = lines[0].includes(";") && !lines[0].includes(",") ? ";" : lines[0].includes("\t") ? "\t" : ",";
  const head = lines[0].toLowerCase().split(sep).map((h) => h.trim().replace(/["<>\uFEFF]/g, ""));
  const col = (...names) => {
    const exact = head.findIndex((h) => names.includes(h));
    return exact >= 0 ? exact : head.findIndex((h) => names.some((n) => h.startsWith(n)));
  };
  const ti = col("time", "date", "timestamp", "datetime");
  const di = head.indexOf("date"), clock = head.indexOf("time");
  const split = di >= 0 && clock >= 0; // the day and the hour are in two columns
  const [oi, hi, li, ci] = [col("open", "o"), col("high", "h"), col("low", "l"), col("close", "c")];
  const vi = col("volume", "tickvol", "vol", "v");
  const num = (x) => (x === undefined || x === "" ? NaN : Number(sep === "," ? x : x.replace(",", "."))); // "1,0845" in European exports
  if ([ti, oi, hi, li, ci].some((i) => i < 0)) throw new Error("CSV трябва да има колони time, open, high, low, close.");
  const candles = [];
  for (const line of lines.slice(1)) {
    const f = line.split(sep).map((x) => x.trim().replace(/"/g, ""));
    if (f.length < 5) continue;
    const t = csvTime(split ? `${f[di]} ${f[clock]}` : f[ti]);
    candles.push({ t, o: num(f[oi]), h: num(f[hi]), l: num(f[li]), c: num(f[ci]), v: vi >= 0 ? num(f[vi]) || 0 : 0 });
  }
  const symbol = (name.match(/[A-Z]{3,6}\d{0,3}/) || [name])[0];
  return addDataset({ name, symbol, interval: "csv", source: "csv" }, checkCandles(candles, "csv", 0, { source: "csv" }).candles); // sorted, without broken or repeated rows
}

/** Synthetic random-walk data with trending and ranging regimes. For trying the tools only. */
export function loadSynthetic({ bars = 2000, start = 100 }) {
  bars = Math.max(200, Math.min(10000, Number(bars) || 2000));
  let price = start, drift = 0, vol = 0.006, t = Date.now() - bars * 3600_000;
  const candles = [];
  for (let i = 0; i < bars; i++) {
    if (i % 150 === 0) { drift = (Math.random() - 0.5) * 0.0016; vol = 0.003 + Math.random() * 0.007; }
    const o = price;
    const steps = Array.from({ length: 6 }, () => drift / 6 + (Math.random() - 0.5) * vol);
    let h = o, l = o, p = o;
    for (const s of steps) { p *= 1 + s; h = Math.max(h, p); l = Math.min(l, p); }
    candles.push({ t, o: +o.toFixed(4), h: +h.toFixed(4), l: +l.toFixed(4), c: +p.toFixed(4), v: Math.round(1000 + Math.random() * 5000) });
    price = p;
    t += 3600_000;
  }
  return addDataset({ name: `SYNTHETIC · ${bars} bars`, symbol: "SYNTH", interval: "1h", source: "synthetic" }, candles);
}

const strategyStore = jsonFile("strategies.json", { items: [] });

// ── strategy versions & lifecycle ────────────────────────────
// status: draft → validated | rejected → forward (demo trading) → approved · retired
export const STRATEGY_STATUS = ["draft", "validated", "rejected", "forward", "approved", "retired"];
const RULE_KEYS = ["long", "short", "atrPeriod", "slAtr", "tpRR", "riskPct", "costR", "exitOnOpposite", "trailAtr", "htf"];
const rulesOf = (s) => Object.fromEntries(RULE_KEYS.map((k) => [k, s[k] ?? null]));

function migrate(items) {
  for (const s of items) {
    if (!s.version) {
      s.version = 1;
      s.versions = [{ v: 1, rules: rulesOf(s), savedAt: s.createdAt || Date.now(), note: "първа версия" }];
    }
    s.status ||= "draft";
  }
  return items;
}
export const listStrategies = () => migrate(strategyStore.get().items);
export const getStrategy = (id) => listStrategies().find((x) => x.id === id) || null;

/** Save rules. Changing the rules creates a new version and resets validation (status back to draft). */
export function saveStrategy(input, lastBacktest, { note = "", source = "ти" } = {}) {
  const s = StrategySchema.parse(input);
  const items = listStrategies();
  const existing = items.find((x) => x.name.toLowerCase() === s.name.toLowerCase());
  if (existing) {
    const changed = JSON.stringify(rulesOf(existing)) !== JSON.stringify(rulesOf(s));
    Object.assign(existing, s, { updatedAt: Date.now(), ...(lastBacktest ? { lastBacktest } : {}) });
    if (changed) {
      existing.version += 1;
      existing.versions.push({ v: existing.version, rules: rulesOf(s), savedAt: Date.now(), note: note || `редакция от ${source}` });
      if (existing.versions.length > 30) existing.versions.shift();
      existing.status = "draft";
      existing.validation = null;
      existing.forward = null;
    }
  } else {
    items.push({ ...s, id: crypto.randomUUID().slice(0, 8), enabled: false, status: "draft", version: 1, versions: [{ v: 1, rules: rulesOf(s), savedAt: Date.now(), note: note || `създадена от ${source}` }], createdAt: Date.now(), updatedAt: Date.now(), lastBacktest: lastBacktest ?? null, source });
  }
  strategyStore.save();
  return items.find((x) => x.name.toLowerCase() === s.name.toLowerCase());
}

export function patchStrategy(id, patch) {
  const s = getStrategy(id);
  if (!s) throw new Error("Няма такава стратегия.");
  Object.assign(s, patch, { updatedAt: Date.now() });
  strategyStore.save();
  return s;
}

export function setStrategyEnabled(id, enabled) {
  const s = getStrategy(id);
  if (!s) throw new Error("Няма такава стратегия.");
  s.enabled = Boolean(enabled);
  strategyStore.save();
  return s;
}

export function deleteStrategy(id) {
  const st = strategyStore.get();
  st.items = st.items.filter((x) => x.id !== id);
  strategyStore.save();
}

export function runBacktest(datasetId, strategyInput) {
  const { meta, candles } = getDataset(datasetId);
  const costs = costModel(meta.symbol);
  const r = backtestCandles(candles, strategyInput, { tf: datasetTf({ meta, candles }), costs });
  return { dataset: meta, costs, strategy: r.strategy, stats: r.stats, trades: r.trades.slice(-400), curve: r.curve, warning: r.trades.length < 30 ? "Под 30 сделки — резултатът не е статистически надежден." : null };
}

// ── market snapshot for AI analysis ──────────────────────────

export function marketSnapshot(datasetId) {
  const { meta, candles } = getDataset(datasetId);
  const closes = candles.map((c) => c.c);
  const n = candles.length - 1;
  const e20 = ema(closes, 20), e50 = ema(closes, 50), e200 = ema(closes, 200);
  const r = rsi(closes, 14), a = atr(candles, 14);
  const look = Math.min(100, n);
  const recent = candles.slice(-look);
  const pct = (k) => (n >= k ? +(((closes[n] - closes[n - k]) / closes[n - k]) * 100).toFixed(2) : null);
  return {
    market: meta.name,
    source: meta.source,
    lastClose: closes[n],
    lastTime: new Date(candles[n].t).toISOString(),
    change: { last10Bars: pct(10), last50Bars: pct(50), last200Bars: pct(200) },
    ema20: +e20[n]?.toFixed(5), ema50: +e50[n]?.toFixed(5), ema200: Number.isFinite(e200[n]) ? +e200[n].toFixed(5) : null,
    trend: e20[n] > e50[n] && (!Number.isFinite(e200[n]) || closes[n] > e200[n]) ? "up" : e20[n] < e50[n] && (!Number.isFinite(e200[n]) || closes[n] < e200[n]) ? "down" : "mixed",
    rsi14: +r[n]?.toFixed(1),
    atr14: +a[n]?.toFixed(5),
    atrPctOfPrice: +((a[n] / closes[n]) * 100).toFixed(3),
    rangeHigh: Math.max(...recent.map((c) => c.h)),
    rangeLow: Math.min(...recent.map((c) => c.l)),
    rangeBars: look,
  };
}
