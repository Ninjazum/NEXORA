// Live candles for the Strategy Runner, Scanner and Lab.
// Sources: the broker through the MT5 bridge (forex, metals, indices — EA v1.1+) or Binance public data (crypto).
// Only CLOSED bars are returned — the forming bar is dropped so signals never repaint.
import { mt5Status, requestBars } from "./mt5.js";
import { TF_MS } from "./backtest.js";
import { checkCandles, recordReport, DataQualityError } from "./data-quality.js";

// the second host serves public market data only and also answers where the main one is not reachable
const BINANCE = () => (process.env.NEXORA_BINANCE_MOCK ? [process.env.NEXORA_BINANCE_MOCK] : ["https://api.binance.com", "https://data-api.binance.vision"]);
const CRYPTO = { BTCUSD: "BTCUSDT", ETHUSD: "ETHUSDT" };
const cache = new Map(); // `${symbol}|${tf}` → { at, candles, source }

export const binanceSymbol = (s) => CRYPTO[s] || (/USDT$/.test(s) ? s : null);

function dropForming(candles, tf) {
  const ms = TF_MS[tf];
  const now = Date.now();
  return candles.filter((c) => c.t + ms <= now);
}

async function klines(query) {
  let last;
  for (const host of BINANCE()) {
    try {
      const res = await fetch(`${host}/api/v3/klines?${query}`, { signal: AbortSignal.timeout(15000) });
      if (res.ok) return await res.json();
      last = new Error(`Binance ${res.status}`);
      if (res.status === 400 || res.status === 429 || res.status === 418) break; // a wrong request or a rate limit is the same everywhere
    } catch (err) {
      last = err;
    }
  }
  throw last;
}

async function fromBinance(symbol, tf, bars) {
  const sym = binanceSymbol(symbol);
  let out = [];
  let endTime;
  while (out.length < bars) {
    const limit = Math.min(1000, bars - out.length + 1);
    const rows = await klines(`symbol=${sym}&interval=${tf}&limit=${limit}${endTime ? `&endTime=${endTime}` : ""}`);
    if (!Array.isArray(rows) || !rows.length) break;
    out = rows.map((r) => ({ t: Number(r[0]), o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[5] })).concat(out);
    endTime = rows[0][0] - 1;
    if (rows.length < limit) break;
  }
  return out;
}

/** Which source can serve a symbol right now. */
export function sourceFor(symbol) {
  const m = mt5Status();
  if (m.connected && (m.symbols.find((s) => s.nx === symbol)?.broker || !binanceSymbol(symbol))) return "mt5";
  if (binanceSymbol(symbol)) return "binance";
  return null;
}

/**
 * Closed candles, newest last, cleaned by the Data Quality Guard. Cached until the next bar is due.
 * purpose "live" (Runner, Scanner, trailing) refuses a broken or stale series; "research" (Lab, Discovery)
 * accepts an older series but never one with many invalid bars or holes.
 */
export async function getCandles(symbol, tf, bars = 500, { purpose = "live" } = {}) {
  if (!TF_MS[tf]) throw new Error(`Непознат таймфрейм ${tf}`);
  const key = `${symbol}|${tf}`;
  const hit = cache.get(key);
  const ms = TF_MS[tf];
  // fresh enough: fetched recently and no newer bar can have closed since the last one we have
  if (hit && hit.requested >= bars && Date.now() < hit.at + Math.min(ms / 4, 300_000) && Date.now() < (hit.candles.at(-1)?.t ?? 0) + 2 * ms) {
    guard(hit.report, purpose);
    return { candles: hit.candles.slice(-bars), source: hit.source, quality: hit.report };
  }
  const source = sourceFor(symbol);
  if (!source) throw new Error(`Няма източник на данни за ${symbol}: свържи MT5 (EA v1.1+) или ползвай крипто символ`);
  const raw = source === "mt5" ? await requestBars(symbol, tf, bars + 1) : await fromBinance(symbol, tf, bars + 1);
  const { candles: clean, report } = checkCandles(dropForming(raw, tf), tf, ms, { source, symbol });
  recordReport(report);
  const candles = clean.slice(-bars);
  if (candles.length < 50) throw new Error(`${symbol} ${tf}: само ${candles.length} свещи от ${source}`);
  cache.set(key, { at: Date.now(), candles, source, requested: bars, report });
  guard(report, purpose);
  return { candles, source, quality: report };
}

function guard(report, purpose) {
  if (purpose === "live" ? report.severe : !report.researchOk) throw new DataQualityError(`Данните за ${report.symbol} ${report.tf} са с лошо качество: ${report.issues.join("; ") || "твърде малко свещи"}`);
}

export const clearCandleCache = () => cache.clear();
