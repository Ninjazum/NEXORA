// Market Data Quality Guard.
// Candles: invalid bars (NaN, high < low, close outside the range, ≤ 0) are dropped, duplicates removed, order fixed;
// unexplained gaps, spikes and a stale last bar are measured. Live work (Runner, Scanner) refuses a series that is
// too broken or too old; research may use an older series but never one with invalid bars.
// Quotes (MT5): a quote that has not changed for too long, a crossed quote, a spread far above normal, or a signal price
// far from the broker's price blocks new entries. Every check is reported on Market Watch.
export class DataQualityError extends Error {}

const reports = new Map(); // `${symbol}|${tf}` → last report
const quotes = new Map(); // symbol → { bid, ask, changedAt, typical, samples }

const median = (xs) => {
  const a = xs.filter(Number.isFinite).sort((x, y) => x - y);
  return a.length ? a[Math.floor(a.length / 2)] : null;
};

/** Saturday or Sunday (UTC) — FX, metals and indices do not trade; Binance does. */
const weekendUtc = (t) => {
  const d = new Date(t).getUTCDay();
  return d === 0 || d === 6;
};
function gapExplained(prevT, nextT, ms, source) {
  if (source === "binance") return false; // 24/7 market: any gap is missing data
  for (let t = prevT + ms; t < nextT; t += Math.max(ms, 3600e3)) if (weekendUtc(t)) return true;
  return nextT - prevT <= 3 * 3600e3 + ms; // daily maintenance break of CFD brokers
}

/**
 * Validate and clean a candle series. Returns { candles, report }.
 * report.severe → the series must not drive live decisions.
 */
export function checkCandles(raw, tf, ms, { source = "binance", now = Date.now(), symbol = "" } = {}) {
  const issues = [];
  const valid = [];
  let invalid = 0;
  for (const c of raw) {
    const ok = [c.t, c.o, c.h, c.l, c.c].every(Number.isFinite) && c.o > 0 && c.h > 0 && c.l > 0 && c.c > 0 && c.h >= Math.max(c.o, c.c, c.l) - 1e-12 && c.l <= Math.min(c.o, c.c, c.h) + 1e-12;
    if (ok) valid.push(c);
    else invalid++;
  }
  valid.sort((a, b) => a.t - b.t);
  const candles = [];
  let duplicates = 0;
  for (const c of valid) {
    if (candles.length && candles.at(-1).t === c.t) {
      duplicates++;
      candles[candles.length - 1] = c;
    } else candles.push(c);
  }
  let gaps = 0, missingBars = 0;
  for (let i = 1; i < candles.length; i++) {
    const d = candles[i].t - candles[i - 1].t;
    if (d > 1.5 * ms && !gapExplained(candles[i - 1].t, candles[i].t, ms, source)) {
      gaps++;
      missingBars += Math.round(d / ms) - 1;
    }
  }
  // spikes: a bar range or a close-to-close move many times larger than usual
  const ranges = candles.map((c) => (c.h - c.l) / c.c);
  const moves = candles.slice(1).map((c, i) => Math.abs(c.c / candles[i].c - 1));
  const mr = median(ranges), mm = median(moves);
  let spikes = 0;
  for (let i = 1; i < candles.length; i++) {
    const r = ranges[i], m = moves[i - 1];
    if ((mr > 0 && r > 25 * mr && r > 0.01) || (mm > 0 && m > 25 * mm && m > 0.01)) spikes++;
  }
  const last = candles.at(-1);
  const lastAge = last ? now - (last.t + ms) : Infinity;
  const closedMarket = source !== "binance" && weekendUtc(now);
  const stale = !closedMarket && lastAge > 2 * ms + 120_000;
  const bad = invalid + duplicates;
  if (invalid) issues.push(`${invalid} невалидни свещи премахнати`);
  if (duplicates) issues.push(`${duplicates} дублирани свещи`);
  if (gaps) issues.push(`${gaps} дупки (${missingBars} липсващи свещи)`);
  if (spikes) issues.push(`${spikes} подозрителни скока`);
  if (stale) issues.push(`последната свещ е отпреди ${Math.round(lastAge / 60000)} мин.`);
  const n = Math.max(1, raw.length);
  const report = {
    symbol, tf, source, at: now, bars: candles.length, invalid, duplicates, gaps, missingBars, spikes,
    lastAge: Number.isFinite(lastAge) ? lastAge : null, stale,
    severe: invalid / n > 0.01 || missingBars / n > 0.02 || stale || candles.length < 2,
    researchOk: invalid / n <= 0.01 && missingBars / n <= 0.05 && candles.length >= 2,
    issues,
  };
  return { candles, report };
}

export function recordReport(report) {
  reports.set(`${report.symbol}|${report.tf}`, report);
}
export const qualityReports = () => [...reports.values()].sort((a, b) => Number(b.severe) - Number(a.severe) || a.symbol.localeCompare(b.symbol));

// ── live quotes (MT5) ─────────────────────────────────────────
/** Called on every EA poll with the broker's bid/ask. Keeps when the quote last changed and the usual spread. */
export function observeQuote(symbol, bid, ask, now = Date.now()) {
  if (!(bid > 0 && ask > 0)) return;
  const q = quotes.get(symbol) || { bid: 0, ask: 0, changedAt: now, typical: null, samples: 0 };
  if (q.bid !== bid || q.ask !== ask) q.changedAt = now;
  q.bid = bid;
  q.ask = ask;
  const spread = (ask - bid) / ((ask + bid) / 2);
  if (ask >= bid) {
    // slow average that a single wide quote barely moves
    q.typical = q.typical == null ? spread : q.typical + (spread - q.typical) * 0.02;
    q.samples++;
  }
  quotes.set(symbol, q);
}

/** Is the broker's quote good enough to open a position at `price`? */
export function quoteCheck(symbol, price, { quoteStaleSec = 120, staleSec = quoteStaleSec, maxSpreadX = 3, maxDeviationPct = 1 } = {}, now = Date.now()) {
  const q = quotes.get(symbol);
  if (!q) return { ok: false, detail: "няма котировка от брокера" };
  if (q.ask < q.bid) return { ok: false, detail: `обърната котировка (bid ${q.bid} > ask ${q.ask})` };
  const age = (now - q.changedAt) / 1000;
  if (!weekendUtc(now) && age > staleSec) return { ok: false, detail: `котировката не се е променяла ${Math.round(age)} сек.` };
  const mid = (q.bid + q.ask) / 2;
  const spread = (q.ask - q.bid) / mid;
  if (q.samples >= 30 && q.typical > 0 && spread > maxSpreadX * q.typical) return { ok: false, detail: `спредът е ${(spread / q.typical).toFixed(1)}× по-широк от обичайния` };
  const dev = price > 0 ? (Math.abs(price - mid) / mid) * 100 : 0;
  if (dev > maxDeviationPct) return { ok: false, detail: `цената на сигнала ${price} е на ${dev.toFixed(2)}% от цената при брокера ${mid.toFixed(5)}` };
  return { ok: true, detail: `спред ${(spread * 1e4).toFixed(1)} bp · обновена преди ${Math.round(age)} сек.` };
}
export const quoteStates = (now = Date.now()) => [...quotes.entries()].map(([symbol, q]) => ({ symbol, bid: q.bid, ask: q.ask, ageSec: Math.round((now - q.changedAt) / 1000), spreadBp: +(((q.ask - q.bid) / ((q.ask + q.bid) / 2)) * 1e4).toFixed(2), typicalBp: q.typical == null ? null : +(q.typical * 1e4).toFixed(2) }));
export const resetQuotes = () => quotes.clear();
