// Financial data registry — every number in an analysis is a FACT with its source, link, time and status:
//   live · delayed · historical · calculated (our arithmetic from other facts) · unknown (could not get it — never guessed)
// Free sources only (no keys needed): Binance (crypto candles), CoinGecko (crypto market, supply, community,
// developer data), alternative.me (crypto Fear & Greed), DefiLlama (DeFi TVL / fees), Stooq (stock / ETF daily
// candles), SEC EDGAR (US company financials — SEC asks for a User-Agent; set NEXORA_SEC_USER_AGENT), and MT5 / the
// existing market data for currencies, metals and indices. In the "strict-offline" privacy mode nothing is fetched.
import { networkAllowed } from "../ai-gateway.js";
import { SYMBOLS, normalizeSymbol } from "../trading/symbols.js";

const BASE = {
  binance: () => process.env.NEXORA_BINANCE_URL || "https://api.binance.com",
  coingecko: () => process.env.NEXORA_COINGECKO_URL || "https://api.coingecko.com/api/v3",
  fng: () => process.env.NEXORA_FNG_URL || "https://api.alternative.me",
  llama: () => process.env.NEXORA_DEFILLAMA_URL || "https://api.llama.fi",
  stooq: () => process.env.NEXORA_STOOQ_URL || "https://stooq.com",
  sec: () => process.env.NEXORA_SEC_URL || "https://data.sec.gov",
  secFiles: () => process.env.NEXORA_SEC_FILES_URL || "https://www.sec.gov",
};
export const SOURCE_NAMES = { binance: "Binance", coingecko: "CoinGecko", fng: "alternative.me Fear & Greed", llama: "DefiLlama", stooq: "Stooq", sec: "SEC EDGAR", mt5: "MT5 / NEXORA пазарни данни", calc: "изчислено от NEXORA", web: "уеб проучване" };

export class OfflineError extends Error {}
const cache = new Map();
async function get(url, { text = false, headers = {}, ttl = 10 * 60e3 } = {}) {
  if (!networkAllowed()) throw new OfflineError("режим „строго офлайн“ — данни от интернет не се теглят");
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < ttl) return hit.v;
  const res = await fetch(url, { headers: { "user-agent": "NEXORA-Research/1.0", accept: text ? "text/csv,*/*" : "application/json", ...headers }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
  const v = text ? await res.text() : await res.json();
  cache.set(url, { at: Date.now(), v });
  if (cache.size > 400) cache.delete(cache.keys().next().value);
  return v;
}
export const clearFinanceCache = () => cache.clear();

/** The list of facts behind one analysis. */
export class Facts {
  constructor() {
    this.list = [];
  }
  add({ id, label, value, unit = "", source, url = null, asOf = null, status = "historical", note = null }) {
    if (value == null || (typeof value === "number" && !Number.isFinite(value))) return this.unknown(id, label, note || "няма стойност в източника", source);
    const v = typeof value === "number" ? +value.toPrecision(8) : value;
    const f = { id, label, value: v, unit, source, url, asOf: asOf ? new Date(asOf).toISOString() : null, status, note };
    this.list = this.list.filter((x) => x.id !== id).concat(f);
    return f;
  }
  calc(id, label, value, unit = "", note = null) {
    return this.add({ id, label, value, unit, source: "calc", status: "calculated", note });
  }
  unknown(id, label, why, source = null) {
    const f = { id, label, value: null, unit: "", source, url: null, asOf: null, status: "unknown", note: why };
    this.list = this.list.filter((x) => x.id !== id).concat(f);
    return f;
  }
  v(id) {
    return this.list.find((x) => x.id === id)?.value ?? null;
  }
  has(id) {
    return this.v(id) != null;
  }
  known() {
    return this.list.filter((x) => x.status !== "unknown");
  }
}

// ── classification ──
export const FX_SYMBOLS = Object.keys(SYMBOLS).filter((s) => !/^(BTC|ETH)USD$/.test(s));
export function classify(raw, pack) {
  const s = String(raw || "").trim().toUpperCase();
  if (!s) throw new Error("Дай символ (напр. AAPL, BTC, EURUSD).");
  if (pack === "crypto") return { kind: "crypto", symbol: s.replace(/[-/]?(USDT|USD|USDC)$/, "").replace(/[^A-Z0-9]/g, "").slice(0, 15) };
  const n = normalizeSymbol(s);
  if (FX_SYMBOLS.includes(n)) return { kind: "fx", symbol: n };
  if (/^(BTC|ETH)(USD|USDT)?$/.test(s)) return { kind: "crypto", symbol: s.slice(0, 3) };
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(s)) throw new Error(`Непознат символ „${raw}“.`);
  return { kind: "stock", symbol: s };
}

// ── candles ──
/** Daily candles (newest last) for any asset class, with the source. */
export async function dailyCandles({ kind, symbol }, days = 400) {
  if (kind === "crypto") {
    const pair = `${symbol}USDT`;
    try {
      const url = `${BASE.binance()}/api/v3/klines?symbol=${pair}&interval=1d&limit=${Math.min(1000, days)}`;
      const rows = await get(url);
      const now = Date.now();
      const candles = rows.map((r) => ({ t: r[0], o: +r[1], h: +r[2], l: +r[3], c: +r[4], v: +r[7] /* quote volume (USDT) */ })).filter((c) => c.t + 86400e3 <= now);
      if (candles.length >= 30) return { candles, source: "binance", url: `https://www.binance.com/en/trade/${symbol}_USDT`, volumeUnit: "USDT" };
    } catch (err) {
      if (err instanceof OfflineError) throw err;
    }
    const id = await coingeckoId(symbol);
    const mc = await get(`${BASE.coingecko()}/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${Math.min(365, days)}&interval=daily`);
    const vol = new Map((mc.total_volumes || []).map(([t, v]) => [Math.floor(t / 86400e3), v]));
    const candles = (mc.prices || []).map(([t, c]) => ({ t, o: c, h: c, l: c, c, v: vol.get(Math.floor(t / 86400e3)) || 0 }));
    return { candles, source: "coingecko", url: `https://www.coingecko.com/en/coins/${id}`, volumeUnit: "USD", closeOnly: true };
  }
  if (kind === "stock") {
    const s = symbol.toLowerCase().includes(".") ? symbol.toLowerCase() : `${symbol.toLowerCase()}.us`;
    const csv = await get(`${BASE.stooq()}/q/d/l/?s=${encodeURIComponent(s)}&i=d`, { text: true });
    const lines = String(csv).trim().split(/\r?\n/);
    if (!/^date/i.test(lines[0] || "")) throw new Error(`Stooq няма данни за ${symbol}`);
    const candles = lines.slice(1).map((l) => l.split(",")).filter((p) => p.length >= 5).map((p) => ({ t: Date.parse(`${p[0]}T21:00:00Z`), o: +p[1], h: +p[2], l: +p[3], c: +p[4], v: +p[5] || 0 })).filter((c) => Number.isFinite(c.c) && c.c > 0).slice(-days);
    if (candles.length < 30) throw new Error(`Stooq: само ${candles.length} дни за ${symbol}`);
    return { candles, source: "stooq", url: `https://stooq.com/q/?s=${s}`, volumeUnit: "акции" };
  }
  const { getCandles } = await import("../trading/market-data.js");
  const r = await getCandles(symbol, "1d", Math.min(days, 500), { purpose: "research" });
  return { candles: r.candles, source: "mt5", url: null, volumeUnit: r.source === "mt5" ? "тикове" : "USDT", via: r.source };
}

// ── crypto ──
const idCache = new Map();
export async function coingeckoId(symbol) {
  const s = symbol.toLowerCase();
  if (idCache.has(s)) return idCache.get(s);
  const r = await get(`${BASE.coingecko()}/search?query=${encodeURIComponent(s)}`, { ttl: 24 * 3600e3 });
  const exact = (r.coins || []).filter((c) => String(c.symbol).toLowerCase() === s).sort((a, b) => (a.market_cap_rank ?? 1e9) - (b.market_cap_rank ?? 1e9));
  if (!exact.length) throw new Error(`CoinGecko не познава символ ${symbol}`);
  idCache.set(s, exact[0].id);
  return exact[0].id;
}
export async function coingeckoCoin(symbol) {
  const id = await coingeckoId(symbol);
  const c = await get(`${BASE.coingecko()}/coins/${encodeURIComponent(id)}?localization=false&tickers=false&market_data=true&community_data=true&developer_data=true&sparkline=false`);
  return { id, coin: c, url: `https://www.coingecko.com/en/coins/${id}` };
}
export async function coingeckoMarkets(n = 50) {
  return get(`${BASE.coingecko()}/coins/markets?vs_currency=usd&order=market_cap_desc&per_page=${Math.min(100, n)}&page=1&price_change_percentage=7d,30d`);
}
export async function coingeckoCategories() {
  return get(`${BASE.coingecko()}/coins/categories?order=market_cap_change_24h_desc`, { ttl: 30 * 60e3 });
}
export async function fearGreed() {
  const r = await get(`${BASE.fng()}/fng/?limit=1`, { ttl: 30 * 60e3 });
  const d = r.data?.[0];
  return d ? { value: Number(d.value), label: d.value_classification, at: Number(d.timestamp) * 1000 } : null;
}
export async function defiProtocol(slug) {
  const p = await get(`${BASE.llama()}/protocol/${encodeURIComponent(slug)}`);
  let fees = null;
  try {
    fees = await get(`${BASE.llama()}/summary/fees/${encodeURIComponent(slug)}?dataType=dailyFees`);
  } catch {}
  return { p, fees, url: `https://defillama.com/protocol/${slug}` };
}

// ── US company financials (SEC EDGAR XBRL company facts) ──
const secUA = () => process.env.NEXORA_SEC_USER_AGENT || "NEXORA-Research/1.0";
export async function secCompany(ticker) {
  const map = await get(`${BASE.secFiles()}/files/company_tickers.json`, { headers: { "user-agent": secUA() }, ttl: 24 * 3600e3 });
  const row = Object.values(map).find((x) => String(x.ticker).toUpperCase() === ticker.toUpperCase());
  if (!row) throw new Error(`SEC няма компания с тикер ${ticker} (не е от САЩ или е ETF)`);
  const cik = String(row.cik_str).padStart(10, "0");
  const facts = await get(`${BASE.sec()}/api/xbrl/companyfacts/CIK${cik}.json`, { headers: { "user-agent": secUA() }, ttl: 6 * 3600e3 });
  return { cik, name: row.title, facts, url: `https://www.sec.gov/cgi-bin/browse-edgar?action=getcompany&CIK=${cik}` };
}
/** The latest annual (10-K, FY) and trailing values of a us-gaap concept; unit USD unless given. */
export function secSeries(facts, concepts, unit = "USD") {
  for (const c of [].concat(concepts)) {
    const u = facts?.facts?.["us-gaap"]?.[c]?.units?.[unit] || facts?.facts?.dei?.[c]?.units?.[unit];
    if (!u?.length) continue;
    const annual = u.filter((x) => x.form === "10-K" && x.fp === "FY" && x.start && (Date.parse(x.end) - Date.parse(x.start)) / 86400e3 > 300).sort((a, b) => Date.parse(a.end) - Date.parse(b.end));
    const dedup = [...new Map(annual.map((x) => [x.end, x])).values()];
    const instant = u.filter((x) => !x.start).sort((a, b) => Date.parse(a.end) - Date.parse(b.end));
    return { concept: c, annual: dedup, latestInstant: instant.at(-1) || null };
  }
  return null;
}
