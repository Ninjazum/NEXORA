// Trading Intelligence for the AI: live quotes, multi-timeframe analysis and market hours — always with the data
// source, the timestamp and an honest status: live · stale · closed (last quote) · historical (last closed bar) ·
// unknown. A price is never invented: with no source the answer says so and points to a web search instead.
import { normalizeSymbol, SYMBOLS } from "../trading/symbols.js";
import { mt5Status } from "../trading/mt5.js";
import { quoteStates } from "../trading/data-quality.js";
import { getCandles, binanceSymbol, sourceFor } from "../trading/market-data.js";
import { regimeOf } from "../trading/runner.js";
import { rsi, atr, ema } from "../trading/indicators.js";
import { calendarState, symbolCurrencies } from "../trading/calendar.js";

const BINANCE = () => process.env.NEXORA_BINANCE_MOCK || "https://api.binance.com";
const isCrypto = (s) => Boolean(binanceSymbol(s)) || /^(BTC|ETH|SOL|XRP|BNB|ADA|DOGE)/.test(s);

/** Is the market open now? Forex / metals / CFD indices: Sunday 17:00 → Friday 17:00 New York time. Crypto: always. */
export function marketStatus(symbol, now = Date.now()) {
  if (isCrypto(symbol)) return { open: true, note: "крипто — търгува се 24/7" };
  const ny = new Date(new Date(now).toLocaleString("en-US", { timeZone: "America/New_York" }));
  const day = ny.getDay(), h = ny.getHours() + ny.getMinutes() / 60;
  const closed = day === 6 || (day === 5 && h >= 17) || (day === 0 && h < 17);
  if (closed) return { open: false, note: "пазарът е затворен за уикенда (петък 17:00 – неделя 17:00 Ню Йорк)" };
  if (h >= 17 && h < 18 && !/^(EUR|GBP|USD|AUD|NZD|CAD|CHF|JPY){2}$/.test(symbol)) return { open: false, note: "дневна пауза на CFD/металите (17:00–18:00 Ню Йорк)" };
  return { open: true, note: "пазарът е отворен (приблизителни часове)" };
}

/** The best available price for a symbol, with source, time and status. */
export async function liveQuote(raw, now = Date.now()) {
  const symbol = normalizeSymbol(String(raw || "")) || String(raw || "").toUpperCase();
  const market = marketStatus(symbol, now);
  const m = mt5Status();
  const q = quoteStates(now).find((x) => x.symbol === symbol);
  if (q && m.connected) {
    const status = !market.open ? "closed" : q.ageSec > 120 ? "stale" : "live";
    return { symbol, bid: q.bid, ask: q.ask, mid: +((q.bid + q.ask) / 2).toFixed(6), spreadBp: q.spreadBp, ageSec: q.ageSec, at: new Date(now - q.ageSec * 1000).toISOString(), status, source: `MT5 брокер ${m.account?.server || ""} (демо #${m.account?.login ?? "?"})`, market };
  }
  const bs = binanceSymbol(symbol);
  if (bs) {
    try {
      const res = await fetch(`${BINANCE()}/api/v3/ticker/bookTicker?symbol=${bs}`, { signal: AbortSignal.timeout(8000) });
      if (res.ok) {
        const j = await res.json();
        const bid = +j.bidPrice, ask = +j.askPrice;
        if (bid > 0 && ask > 0) return { symbol, bid, ask, mid: +((bid + ask) / 2).toFixed(6), at: new Date(now).toISOString(), ageSec: 0, status: "live", source: "Binance (публични данни, спот)", market };
      }
    } catch {}
  }
  if (sourceFor(symbol)) {
    try {
      const { candles, source } = await getCandles(symbol, "1h", 60, { purpose: "research" });
      const c = candles.at(-1);
      return { symbol, last: c.c, at: new Date(c.t + 3600e3).toISOString(), status: "historical", note: "последна ЗАТВОРЕНА часова свещ — не е жива цена", source: source === "mt5" ? `MT5 брокер ${m.account?.server || ""}` : "Binance", market };
    } catch (err) {
      return { symbol, status: "unknown", error: err.message, market, instruction: "Няма надеждна цена. Не давай цена — кажи, че данните липсват, или потърси с web_search и цитирай източника с час." };
    }
  }
  return { symbol, status: "unknown", market, known: Boolean(SYMBOLS[symbol]), instruction: `NEXORA няма източник на цени за ${symbol} (MT5 ${m.connected ? "не подава този символ" : "не е свързан"}). Не давай цена от паметта — използвай web_search и цитирай източника и часа, или кажи, че няма данни.` };
}

// swing points (5-bar fractals) clustered into support / resistance zones
function levels(candles, atrNow) {
  const piv = [];
  for (let i = 2; i < candles.length - 2; i++) {
    const c = candles[i];
    if (c.h >= Math.max(candles[i - 1].h, candles[i - 2].h, candles[i + 1].h, candles[i + 2].h)) piv.push({ p: c.h, t: c.t, type: "high" });
    if (c.l <= Math.min(candles[i - 1].l, candles[i - 2].l, candles[i + 1].l, candles[i + 2].l)) piv.push({ p: c.l, t: c.t, type: "low" });
  }
  const zones = [];
  for (const x of piv) {
    const z = zones.find((z) => Math.abs(z.p - x.p) <= atrNow * 0.5);
    if (z) z.p = (z.p * z.touches + x.p) / (z.touches + 1), z.touches++, (z.last = Math.max(z.last, x.t));
    else zones.push({ p: x.p, touches: 1, last: x.t });
  }
  const last = candles.at(-1).c;
  const fmt = (z) => ({ price: +z.p.toPrecision(6), touches: z.touches, lastTouch: new Date(z.last).toISOString().slice(0, 16) });
  return {
    resistance: zones.filter((z) => z.p > last).sort((a, b) => a.p - b.p).slice(0, 3).map(fmt),
    support: zones.filter((z) => z.p < last).sort((a, b) => b.p - a.p).slice(0, 3).map(fmt),
    structure: (() => {
      const hs = piv.filter((x) => x.type === "high").slice(-2), ls = piv.filter((x) => x.type === "low").slice(-2);
      if (hs.length < 2 || ls.length < 2) return "недостатъчно данни";
      const hh = hs[1].p > hs[0].p, hl = ls[1].p > ls[0].p;
      return hh && hl ? "по-високи върхове и дъна (възходяща)" : !hh && !hl ? "по-ниски върхове и дъна (низходяща)" : "смесена / диапазон";
    })(),
  };
}

/** Multi-timeframe technical picture from CLOSED bars — with source, last bar time and freshness. */
export async function analyzeSymbol(raw, tfs = ["1h", "4h", "1d"]) {
  const symbol = normalizeSymbol(String(raw || "")) || String(raw || "").toUpperCase();
  const market = marketStatus(symbol);
  const out = { symbol, market, timeframes: {}, note: "Изчислено от затворени свещи (не от живия тик). Това е техническа картина, не прогноза и не съвет." };
  for (const tf of tfs.slice(0, 4)) {
    try {
      const { candles, source, quality } = await getCandles(symbol, tf, 300, { purpose: "research" });
      const n = candles.length - 1;
      const closes = candles.map((c) => c.c);
      const a = atr(candles, 14)[n];
      const tfMs = { "15m": 900e3, "30m": 1800e3, "1h": 3600e3, "4h": 14400e3, "1d": 86400e3 }[tf] || 3600e3;
      const lastClose = candles[n].t + tfMs;
      out.timeframes[tf] = {
        source: source === "mt5" ? "MT5 брокер" : "Binance",
        lastBarClosed: new Date(lastClose).toISOString(),
        dataStatus: market.open && Date.now() - lastClose > 2 * tfMs ? "stale" : market.open ? "fresh" : "closed market — last session",
        close: closes[n],
        ...regimeOf(candles),
        rsi14: +rsi(closes, 14)[n]?.toFixed(1),
        atr14: +a?.toPrecision(5),
        ema20: +ema(closes, 20)[n]?.toPrecision(6), ema50: +ema(closes, 50)[n]?.toPrecision(6), ema200: Number.isFinite(ema(closes, 200)[n]) ? +ema(closes, 200)[n].toPrecision(6) : null,
        ...levels(candles.slice(-150), a),
        quality: quality?.issues?.length ? quality.issues.slice(0, 3) : "ok",
      };
    } catch (err) {
      out.timeframes[tf] = { error: err.message, dataStatus: "unknown" };
    }
  }
  return out;
}

/** Upcoming economic events for a symbol's currencies (or all), with the calendar's own freshness. */
export function upcomingEvents({ symbol = null, hours = 48, impact = ["High", "Medium"] } = {}) {
  const c = calendarState();
  const ccys = symbol ? symbolCurrencies(normalizeSymbol(symbol) || symbol) : null;
  const now = Date.now();
  const events = c.events.filter((e) => e.time >= now - 3600e3 && e.time <= now + hours * 3600e3 && impact.includes(e.impact) && (!ccys || ccys.includes(e.currency)));
  return { source: c.source, fetchedAt: c.fetchedAt ? new Date(c.fetchedAt).toISOString() : null, stale: c.stale, coversThisWeek: c.coversWeek, note: c.stale ? "календарът е остарял — събития може да липсват" : "календарът покрива само ТАЗИ седмица (до събота)", events: events.slice(0, 40).map((e) => ({ ...e, time: new Date(e.time).toISOString() })) };
}
