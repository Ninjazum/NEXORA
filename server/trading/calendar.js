// Economic calendar (ForexFactory weekly export, public JSON) + news blackout for the risk engine.
// The feed is one file per week (Sunday–Saturday, New York time). A copy that covers the current week is good for
// blackouts even if a refresh fails, so a refused refresh (HTTP 429 — the feed rate-limits) is only a problem when the
// copy is from an earlier week or older than a day: then it is "stale" and Market Watch / Validation warn.
import { log } from "../bus.js";
import { jsonFile } from "../jsonfile.js";
import { SYMBOLS } from "./symbols.js";

const URL_FEED = () => process.env.NEXORA_CALENDAR_URL || "https://nfs.faireconomy.media/ff_calendar_thisweek.json";
const store = jsonFile("calendar.json", { fetchedAt: 0, events: [], error: null });

const INDEX_CCY = { US30: "USD", NAS100: "USD", SPX500: "USD", GER40: "EUR", XAU: "USD", XAG: "USD", BTC: "USD", ETH: "USD" };

/** Currencies a symbol is exposed to (e.g. EURUSD → EUR, USD; NAS100 → USD). */
export function symbolCurrencies(symbol) {
  const s = SYMBOLS[symbol];
  const base = s?.base ?? symbol.slice(0, 3);
  const quote = s?.quote ?? symbol.slice(3, 6);
  return [...new Set([INDEX_CCY[base] ?? base, quote].filter((c) => /^[A-Z]{3}$/.test(c)))];
}

// the feed's week starts Sunday 00:00 New York time (≈ UTC−5); a week key = that Sunday's date
const weekKey = (t) => {
  const d = new Date(t - 5 * 3600e3);
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - d.getUTCDay());
  return d.toISOString().slice(0, 10);
};
/** Does the stored copy cover the current week? */
export function coversWeek(events, now = Date.now()) {
  if (!events.length) return false;
  return weekKey(Math.min(...events.map((e) => e.time))) === weekKey(now) || events.some((e) => weekKey(e.time) === weekKey(now));
}
const isStale = (st, now = Date.now()) => !st.fetchedAt || now - st.fetchedAt > 24 * 3600e3 || !coversWeek(st.events, now);

export async function refreshCalendar(force = false) {
  const st = store.get();
  const now = Date.now();
  // a copy of this week is refreshed every 6 h (only forecasts change); a new week is fetched as soon as it starts
  if (!force && now - st.fetchedAt < 6 * 3600_000 && coversWeek(st.events, now)) return st;
  // the feed rate-limits (HTTP 429): wait as long as it says (Retry-After), and never more than one try per 15 min
  if (st.backoffUntil && now < st.backoffUntil) return st;
  if (!force && st.lastAttempt && now - st.lastAttempt < 15 * 60_000) return st;
  st.lastAttempt = now;
  try {
    const res = await fetch(URL_FEED(), { signal: AbortSignal.timeout(15000), headers: { accept: "application/json", "user-agent": "NEXORA/1.0 (economic calendar, hourly)" } });
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after"));
      const waitMs = Math.min(3600_000, Math.max(15 * 60_000, Number.isFinite(ra) && ra > 0 ? ra * 1000 : 3600_000));
      st.backoffUntil = now + waitMs;
      throw new Error(`HTTP 429 — източникът ограничава заявките, нов опит след ${Math.round(waitMs / 60_000)} мин.`);
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const rows = await res.json();
    if (!Array.isArray(rows)) throw new Error("неочакван формат");
    st.events = rows
      .map((r) => ({ title: String(r.title || "").slice(0, 120), currency: String(r.country || "").toUpperCase(), time: Date.parse(r.date), impact: r.impact, forecast: r.forecast ?? "", previous: r.previous ?? "" }))
      .filter((e) => Number.isFinite(e.time) && /^[A-Z]{3}$/.test(e.currency));
    st.fetchedAt = Date.now();
    st.error = null;
    st.backoffUntil = null;
    store.save();
  } catch (err) {
    st.error = `календарът не се обнови: ${err.message}`;
    store.save();
    // a refused refresh with a good copy of this week is routine, not a warning
    log(isStale(st, now) ? "warn" : "info", "trading", `${st.error}${isStale(st, now) ? "" : " (копието от тази седмица е валидно)"}`);
  }
  return st;
}

export function calendarState() {
  const st = store.get();
  return { fetchedAt: st.fetchedAt, error: st.error, stale: isStale(st), coversWeek: coversWeek(st.events), retryAt: st.backoffUntil && st.backoffUntil > Date.now() ? st.backoffUntil : null, events: [...st.events].sort((a, b) => a.time - b.time), source: "ForexFactory (faireconomy.media)" };
}

/** A high-impact event for the symbol's currencies within ±minutes of now, or null. */
export function newsBlackout(symbol, minutes, impacts = ["High"], now = Date.now()) {
  if (!minutes) return null;
  const ccys = symbolCurrencies(symbol);
  const win = minutes * 60_000;
  return store.get().events.find((e) => impacts.includes(e.impact) && ccys.includes(e.currency) && Math.abs(e.time - now) <= win) || null;
}
