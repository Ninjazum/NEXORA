// The 10 analysis agents (5 trade + 5 crypto, from the imported skill packs) plus the FX extension. Each returns
// { subs: { key: { score 0-20 | null, why, source: "calc" | "ai" | "unknown" } } }. Everything that can be computed
// from data IS computed here (thresholds follow the skill rubrics); qualitative subs (moat, thesis, team…) are left
// null for the AI review, which may fill them only with evidence from the facts.
import { ema, rsi, atr } from "../trading/indicators.js";
import { band, returns, stdev, maxDrawdown, corrBeta, pct, mean } from "./score.js";
import { secSeries } from "./data.js";

export const AGENTS = {
  trade: [
    { id: "trade-technical", dim: "technical", name: "Технически анализ", skill: "trading-skills-agents-trade-technical" },
    { id: "trade-fundamental", dim: "fundamental", name: "Фундаментален анализ", skill: "trading-skills-agents-trade-fundamental" },
    { id: "trade-sentiment", dim: "sentiment", name: "Настроение", skill: "trading-skills-agents-trade-sentiment" },
    { id: "trade-risk", dim: "risk", name: "Риск", skill: "trading-skills-agents-trade-risk" },
    { id: "trade-thesis", dim: "thesis", name: "Инвестиционна теза", skill: "trading-skills-agents-trade-thesis" },
  ],
  crypto: [
    { id: "crypto-fundamental", dim: "fundamental", name: "Фундаментален анализ", skill: "crypto-skills-agents-crypto-fundamental" },
    { id: "crypto-tokenomics", dim: "tokenomics", name: "Токеномика", skill: "crypto-skills-agents-crypto-tokenomics" },
    { id: "crypto-onchain", dim: "onchain", name: "On-chain", skill: "crypto-skills-agents-crypto-onchain" },
    { id: "crypto-sentiment", dim: "sentiment", name: "Настроение", skill: "crypto-skills-agents-crypto-sentiment" },
    { id: "crypto-technical", dim: "technical", name: "Технически анализ", skill: "crypto-skills-agents-crypto-technical" },
  ],
};
const sub = (score, why, source = "calc") => ({ score: score == null ? null : score, why, source: score == null ? "unknown" : source });
const unk = (why) => ({ score: null, why, source: "unknown" });
const f2 = (x, d = 2) => (x == null || !Number.isFinite(x) ? "?" : Number(x).toFixed(d));

/** Technical: trend, momentum, volume, pattern, relative strength (or market structure for crypto). */
export function technical(F, candles, bench, { crypto = false } = {}) {
  const n = candles.length - 1;
  const closes = candles.map((c) => c.c);
  const px = closes[n];
  const e20 = ema(closes, 20)[n], e50 = ema(closes, 50)[n], e200 = ema(closes, 200)[n];
  const e50prev = ema(closes, 50)[Math.max(0, n - 10)];
  F.add({ id: "price", label: "Последна дневна цена (затваряне)", value: px, source: F.priceSource, url: F.priceUrl, asOf: candles[n].t, status: "historical" });
  F.calc("ema20", "EMA 20 (дневна)", e20);
  F.calc("ema50", "EMA 50 (дневна)", e50);
  if (Number.isFinite(e200)) F.calc("ema200", "EMA 200 (дневна)", e200);
  const subs = {};
  // trend: alignment price > 20 > 50 > 200 and the slope of EMA50
  if (Number.isFinite(e50)) {
    let pts = 0;
    if (px > e20) pts += 4;
    if (e20 > e50) pts += 4;
    if (Number.isFinite(e200)) {
      if (e50 > e200) pts += 4;
      if (px > e200) pts += 4;
    } else pts = Math.round(pts * 1.5);
    if (e50 > e50prev) pts += 4;
    subs.trend = sub(pts, `цена ${f2(px)} · EMA20 ${f2(e20)} · EMA50 ${f2(e50)}${Number.isFinite(e200) ? ` · EMA200 ${f2(e200)}` : " · EMA200 няма (малко история)"} · наклон EMA50 ${e50 > e50prev ? "нагоре" : "надолу"}`);
  } else subs.trend = unk("малко история за EMA");
  // momentum: RSI zone + MACD vs signal
  const r = rsi(closes, 14)[n];
  const macd = closes.map((_, i) => ema(closes, 12)[i] - ema(closes, 26)[i]);
  const sig = ema(macd.map((x) => (Number.isFinite(x) ? x : 0)), 9);
  F.calc("rsi14", "RSI 14 (дневен)", r);
  if (Number.isFinite(r)) {
    const rs = band(r, [[20, 2], [35, 6], [50, 10], [60, 16], [68, 18], [75, 12], [85, 6]]);
    const m = Number.isFinite(macd[n]) ? (macd[n] > sig[n] ? 4 : 0) + (macd[n] > macd[n - 3] ? 2 : 0) : 3;
    subs.momentum = sub(Math.min(20, Math.round(rs * 0.7 + m)), `RSI14 ${f2(r, 1)} · MACD ${Number.isFinite(macd[n]) ? (macd[n] > sig[n] ? "над" : "под") : "?"} сигналната линия`);
  } else subs.momentum = unk("малко история за RSI");
  // volume: 20-day vs 50-day average and up-day vs down-day volume
  if (!F.closeOnly && candles.slice(-50).some((c) => c.v > 0)) {
    const v20 = mean(candles.slice(-20).map((c) => c.v)), v50 = mean(candles.slice(-50).map((c) => c.v));
    const last20 = candles.slice(-20);
    const up = last20.filter((c, i, a) => i > 0 && c.c > a[i - 1].c).reduce((a, c) => a + c.v, 0), down = last20.filter((c, i, a) => i > 0 && c.c < a[i - 1].c).reduce((a, c) => a + c.v, 0);
    const udr = down > 0 ? up / down : 2;
    F.calc("vol_ratio_20_50", "Обем: средно 20 дни / 50 дни", v20 / v50);
    F.calc("updown_volume", "Обем в дни нагоре / дни надолу (20 дни)", udr);
    subs.volume = sub(Math.round((band(v20 / v50, [[0.6, 4], [1, 10], [1.4, 18]]) + band(udr, [[0.5, 2], [1, 10], [1.8, 20]])) / 2), `обем 20/50 дни ${f2(v20 / v50)} · нагоре/надолу ${f2(udr)}`);
  } else subs.volume = unk("няма данни за обема");
  // pattern quality: distance to the 52-week high, range compression (ATR now vs 3 months ago), 20-day breakout
  const look = candles.slice(-252);
  const hi = Math.max(...look.map((c) => c.h)), lo = Math.min(...look.map((c) => c.l));
  F.calc("high_52w", "Най-висока цена за 52 седмици", hi);
  F.calc("low_52w", "Най-ниска цена за 52 седмици", lo);
  const a = atr(candles, 14);
  const atrNow = a[n], atrThen = a[Math.max(0, n - 63)];
  if (Number.isFinite(atrNow)) F.calc("atr14", "ATR 14 (дневен)", atrNow);
  if (!F.closeOnly && Number.isFinite(atrNow) && Number.isFinite(atrThen)) {
    const fromHigh = (px / hi - 1) * 100;
    const breakout = px > Math.max(...candles.slice(-21, -1).map((c) => c.h));
    const p = band(fromHigh, [[-50, 2], [-25, 6], [-10, 12], [-3, 16], [0, 18]]) + (atrNow < atrThen ? 1 : -1) + (breakout ? 2 : 0);
    subs.pattern = sub(Math.max(0, Math.min(20, p)), `${f2(fromHigh, 1)}% от 52-седмичния връх${breakout ? " · пробив над 20-дневния връх" : ""} · волатилността ${atrNow < atrThen ? "се свива" : "расте"}`);
  } else subs.pattern = unk("няма High/Low данни");
  // relative strength vs the benchmark (stocks: SPY, crypto: BTC) or market structure (crypto)
  if (crypto) {
    // higher highs / higher lows of 4 consecutive 20-day windows
    const w = [0, 1, 2, 3].map((i) => candles.slice(n - 20 * (4 - i) + 1, n - 20 * (3 - i) + 1)).filter((x) => x.length);
    if (w.length === 4) {
      const hs = w.map((x) => Math.max(...x.map((c) => c.h))), ls = w.map((x) => Math.min(...x.map((c) => c.l)));
      const hh = [1, 2, 3].filter((i) => hs[i] > hs[i - 1]).length, hl = [1, 2, 3].filter((i) => ls[i] > ls[i - 1]).length;
      subs.structure = sub(Math.round(((hh + hl) / 6) * 20), `${hh}/3 по-високи върхове и ${hl}/3 по-високи дъна (20-дневни прозорци)`);
    } else subs.structure = unk("малко история");
  } else if (bench?.candles?.length) {
    const m3 = pct(px, closes[n - 63]), m6 = pct(px, closes[n - 126]);
    const bc = bench.candles.map((c) => c.c), bn = bc.length - 1;
    const b3 = pct(bc[bn], bc[bn - 63]), b6 = pct(bc[bn], bc[bn - 126]);
    if (m3 != null && b3 != null) {
      const rel = (m3 - b3 + (m6 != null && b6 != null ? m6 - b6 : m3 - b3)) / 2;
      F.calc("rel_strength", `Относителна сила спрямо ${bench.name} (средно 3 и 6 мес., п.п.)`, rel, "п.п.");
      subs.relative_strength = sub(band(rel, [[-30, 2], [-10, 6], [0, 10], [10, 15], [30, 20]]), `3 мес. ${f2(m3, 1)}% срещу ${f2(b3, 1)}% за ${bench.name}`);
    } else subs.relative_strength = unk("малко история за сравнение");
  } else subs.relative_strength = unk("няма данни за сравнителния индекс");
  return { subs };
}

/** Risk (trade rubric): volatility, drawdown, liquidity, correlation, event risk. Higher = LOWER risk. */
export function risk(F, candles, bench, { kind, marketCapUsd = null, events = null } = {}) {
  const closes = candles.map((c) => c.c);
  const r = returns(closes.slice(-253));
  const vol = stdev(r) * Math.sqrt(kind === "crypto" ? 365 : 252) * 100;
  F.calc("hv_annual", "Историческа волатилност (годишна)", vol, "%");
  const subs = {};
  const cb = bench?.candles?.length ? corrBeta(candles.slice(-253), bench.candles.slice(-260)) : { corr: null, beta: null };
  if (cb.beta != null) F.calc("beta", `Бета спрямо ${bench.name}`, cb.beta);
  if (cb.corr != null) F.calc("corr_bench", `Корелация спрямо ${bench.name}`, cb.corr);
  // crypto is judged on a crypto scale (BTC itself ~50 % a year), stocks / FX on the rubric's scale
  const volPts = kind === "crypto" ? [[30, 18], [50, 14], [70, 10], [100, 6], [150, 2]] : kind === "fx" ? [[5, 18], [10, 14], [15, 10], [25, 6], [40, 2]] : [[15, 18], [25, 14], [35, 10], [50, 6], [80, 2]];
  subs.volatility = Number.isFinite(vol) ? sub(band(vol, volPts), `годишна волатилност ${f2(vol, 1)}%${cb.beta != null ? ` · бета ${f2(cb.beta)}` : ""}`) : unk("малко история");
  const dd = maxDrawdown(closes.slice(-756)) * 100;
  F.calc("max_drawdown", `Най-голям спад от връх (до 3 г.)`, dd, "%");
  const ddPts = kind === "crypto" ? [[-90, 1], [-75, 4], [-60, 8], [-40, 13], [-25, 18]] : [[-70, 2], [-50, 6], [-32, 10], [-20, 14], [-10, 19]];
  subs.drawdown = sub(band(dd, ddPts), `максимален спад ${f2(dd, 1)}%`);
  const last20 = candles.slice(-20);
  const dollarVol = mean(last20.map((c) => (F.volumeUnit === "акции" ? c.v * c.c : c.v)));
  if (kind !== "fx" && Number.isFinite(dollarVol) && dollarVol > 0) {
    F.calc("dollar_volume_20d", "Среден дневен оборот (20 дни)", dollarVol, "USD");
    const lpts = [[1e6, 2], [1e7, 6], [1e8, 11], [1e9, 16], [1e10, 20]];
    const byVol = band(Math.log10(dollarVol), lpts.map(([x, y]) => [Math.log10(x), y]));
    const byCap = marketCapUsd ? band(Math.log10(marketCapUsd), [[5e8, 4], [2e9, 9], [1e10, 14], [5e10, 18]].map(([x, y]) => [Math.log10(x), y])) : null;
    subs.liquidity = sub(byCap == null ? byVol : Math.round((byVol + byCap) / 2), `оборот ≈ ${Math.round(dollarVol).toLocaleString("en-US")} USD/ден${marketCapUsd ? ` · капитализация ≈ ${Math.round(marketCapUsd / 1e6).toLocaleString("en-US")} млн. USD` : ""}`);
  } else subs.liquidity = kind === "fx" ? sub(18, "основна валутна двойка / метал / индекс — много ликвиден пазар") : unk("няма данни за оборота");
  subs.correlation = cb.corr != null ? sub(band(Math.abs(cb.corr), [[0.3, 18], [0.5, 14], [0.7, 10], [0.9, 6], [1, 2]]), `корелация ${f2(cb.corr)} спрямо ${bench.name}`) : unk("няма сравнителни данни");
  if (events) {
    const hi = events.filter((e) => e.impact === "High").length;
    subs.event = sub(hi === 0 ? 17 : hi <= 2 ? 11 : 6, hi ? `${hi} важни икономически събития в следващите 72 ч.` : "няма важни събития в следващите 72 ч. (календар)");
  } else subs.event = unk(kind === "stock" ? "датата на отчета не е позната от безплатен източник — виж /trade earnings" : "няма календар на събития за този актив");
  return { subs, hv: vol, beta: cb.beta, corr: cb.corr };
}

/** Stock fundamentals from SEC EDGAR (10-K annual data) + the price. Moat is qualitative → AI review. */
export function fundamentalStock(F, sec, px) {
  const subs = {};
  const rev = secSeries(sec.facts, ["RevenueFromContractWithCustomerExcludingAssessedTax", "Revenues", "SalesRevenueNet"]);
  const ni = secSeries(sec.facts, ["NetIncomeLoss"]);
  const op = secSeries(sec.facts, ["OperatingIncomeLoss"]);
  const eps = secSeries(sec.facts, ["EarningsPerShareDiluted"], "USD/shares");
  const liab = secSeries(sec.facts, ["Liabilities"]);
  const eq = secSeries(sec.facts, ["StockholdersEquity"]);
  const ca = secSeries(sec.facts, ["AssetsCurrent"]);
  const cl = secSeries(sec.facts, ["LiabilitiesCurrent"]);
  const shares = secSeries(sec.facts, ["EntityCommonStockSharesOutstanding"], "shares");
  const last = (s) => s?.annual?.at(-1) || null;
  const prev = (s) => s?.annual?.at(-2) || null;
  const add = (id, label, s, unit = "USD") => s && F.add({ id, label: `${label} (${s.fy || ""} ${s.form || ""})`.trim(), value: s.val, unit, source: "sec", url: sec.url, asOf: s.end, status: "historical" });
  add("revenue", "Приходи — последна година", last(rev));
  add("revenue_prev", "Приходи — предходна година", prev(rev));
  add("net_income", "Нетна печалба — последна година", last(ni));
  add("operating_income", "Оперативна печалба — последна година", last(op));
  add("eps_diluted", "Разреден EPS — последна година", last(eps), "USD");
  add("liabilities", "Задължения", liab?.latestInstant || last(liab));
  add("equity", "Собствен капитал", eq?.latestInstant || last(eq));
  add("current_assets", "Текущи активи", ca?.latestInstant || last(ca));
  add("current_liabilities", "Текущи задължения", cl?.latestInstant || last(cl));
  if (shares?.latestInstant) F.add({ id: "shares", label: "Акции в обращение", value: shares.latestInstant.val, unit: "бр.", source: "sec", url: sec.url, asOf: shares.latestInstant.end });
  const mcap = F.has("shares") ? F.v("shares") * px : null;
  if (mcap) F.calc("market_cap", "Пазарна капитализация (цена × акции)", mcap, "USD");
  // valuation: P/E and P/S
  const pe = F.has("eps_diluted") && F.v("eps_diluted") > 0 ? px / F.v("eps_diluted") : null;
  const ps = mcap && F.has("revenue") ? mcap / F.v("revenue") : null;
  if (pe) F.calc("pe", "P/E (цена / разреден EPS за последната година)", pe);
  if (ps) F.calc("ps", "P/S (капитализация / приходи)", ps);
  subs.valuation = pe || ps ? sub(Math.round(((pe ? band(pe, [[8, 19], [15, 16], [25, 12], [40, 7], [80, 2]]) : 0) + (ps ? band(ps, [[1, 19], [3, 15], [6, 11], [12, 6], [25, 2]]) : 0)) / ((pe ? 1 : 0) + (ps ? 1 : 0))), `${pe ? `P/E ${f2(pe, 1)}` : "P/E ? (загуба или няма EPS)"} · ${ps ? `P/S ${f2(ps, 1)}` : "P/S ?"}`) : unk("няма EPS / приходи / брой акции в SEC");
  const g = F.has("revenue") && F.has("revenue_prev") ? pct(F.v("revenue"), F.v("revenue_prev")) : null;
  if (g != null) F.calc("revenue_growth", "Ръст на приходите (годишен)", g, "%");
  subs.growth = g != null ? sub(band(g, [[-10, 2], [0, 6], [5, 10], [15, 15], [30, 20]]), `приходи ${g >= 0 ? "+" : ""}${f2(g, 1)}% за година`) : unk("няма две години приходи в SEC");
  const nm = F.has("net_income") && F.has("revenue") ? (F.v("net_income") / F.v("revenue")) * 100 : null;
  const om = F.has("operating_income") && F.has("revenue") ? (F.v("operating_income") / F.v("revenue")) * 100 : null;
  if (nm != null) F.calc("net_margin", "Нетен марж", nm, "%");
  if (om != null) F.calc("op_margin", "Оперативен марж", om, "%");
  subs.profitability = nm != null || om != null ? sub(band(om ?? nm, [[-10, 1], [0, 5], [10, 11], [20, 16], [30, 20]]), `оперативен марж ${f2(om, 1)}% · нетен ${f2(nm, 1)}%`) : unk("няма печалба / приходи в SEC");
  const de = F.has("liabilities") && F.has("equity") && F.v("equity") > 0 ? F.v("liabilities") / F.v("equity") : null;
  const cr = F.has("current_assets") && F.has("current_liabilities") && F.v("current_liabilities") > 0 ? F.v("current_assets") / F.v("current_liabilities") : null;
  if (de != null) F.calc("debt_equity", "Задължения / собствен капитал", de);
  if (cr != null) F.calc("current_ratio", "Текущо съотношение", cr);
  subs.financial_health = de != null || cr != null ? sub(Math.round(((de != null ? band(de, [[0.3, 19], [1, 15], [2, 10], [4, 5], [8, 1]]) : 0) + (cr != null ? band(cr, [[0.6, 3], [1, 9], [1.5, 15], [2.5, 19]]) : 0)) / ((de != null ? 1 : 0) + (cr != null ? 1 : 0))), `задължения/капитал ${f2(de)} · текущо съотношение ${f2(cr)}`) : unk("няма баланс в SEC");
  subs.moat = unk("качествена оценка — от AI прегледа, само с доказателства");
  return { subs, marketCap: mcap };
}

/** Crypto fundamentals / tokenomics / sentiment / on-chain from CoinGecko (+ Fear & Greed, DefiLlama chains). */
export function cryptoDims(F, cg, { fng = null, category = null } = {}) {
  const c = cg.coin, md = c.market_data || {}, com = c.community_data || {}, dev = c.developer_data || {};
  const at = c.last_updated || null;
  const add = (id, label, value, unit = "", status = "delayed") => F.add({ id, label, value, unit, source: "coingecko", url: cg.url, asOf: at, status });
  add("cg_price", "Цена (CoinGecko)", md.current_price?.usd, "USD");
  add("market_cap", "Пазарна капитализация", md.market_cap?.usd, "USD");
  add("market_cap_rank", "Място по капитализация", c.market_cap_rank ?? md.market_cap_rank);
  add("fdv", "Напълно разводнена стойност (FDV)", md.fully_diluted_valuation?.usd, "USD");
  add("circulating", "Токени в обращение", md.circulating_supply);
  add("total_supply", "Общо предлагане", md.total_supply);
  add("max_supply", "Максимално предлагане", md.max_supply);
  add("change_30d", "Промяна за 30 дни", md.price_change_percentage_30d, "%");
  add("ath_change", "Под историческия връх", md.ath_change_percentage?.usd, "%");
  if (c.genesis_date) add("genesis", "Начало на проекта", c.genesis_date, "", "historical");
  add("dev_commits_4w", "Commits за 4 седмици (GitHub)", dev.commit_count_4_weeks, "", "delayed");
  add("dev_stars", "GitHub звезди", dev.stars);
  add("tw_followers", "Последователи в X/Twitter", com.twitter_followers);
  add("reddit_subs", "Абонати в Reddit", com.reddit_subscribers);
  add("sentiment_up", "Положителни гласове в CoinGecko", c.sentiment_votes_up_percentage, "%");
  F.add({ id: "categories", label: "Категории", value: (c.categories || []).filter(Boolean).slice(0, 6).join(", ") || null, source: "coingecko", url: cg.url, asOf: at });
  F.add({ id: "description", label: "Описание на проекта (от CoinGecko)", value: String(c.description?.en || "").replace(/<[^>]+>/g, "").slice(0, 1500) || null, source: "coingecko", url: cg.url, asOf: at });
  if (fng) F.add({ id: "fear_greed", label: "Crypto Fear & Greed индекс", value: fng.value, unit: `/100 (${fng.label})`, source: "fng", url: "https://alternative.me/crypto/fear-and-greed-index/", asOf: fng.at, status: "delayed" });
  if (category) F.add({ id: "category_mcap_24h", label: `Категория „${category.name}“: промяна на капитализацията за 24 ч.`, value: category.market_cap_change_24h, unit: "%", source: "coingecko", url: "https://www.coingecko.com/en/categories", status: "delayed" });

  const rank = F.v("market_cap_rank");
  const ageY = c.genesis_date ? (Date.now() - Date.parse(c.genesis_date)) / (365 * 86400e3) : null;
  const fundamental = {
    viability: rank ? sub(Math.round((band(rank, [[1, 20], [10, 18], [50, 14], [200, 9], [1000, 3]]) + (ageY != null ? band(ageY, [[0.5, 4], [2, 10], [5, 16], [8, 19]]) : band(rank, [[1, 20], [10, 18], [50, 14], [200, 9], [1000, 3]]))) / 2), `място #${rank}${ageY != null ? ` · на ${f2(ageY, 1)} г.` : ""}`) : unk("няма място по капитализация"),
    team: unk("няма проверим източник за екипа — от AI прегледа само с доказателства"),
    technology: unk("качествена оценка — от AI прегледа само с доказателства"),
    adoption: F.has("dev_commits_4w") || F.has("tw_followers") ? sub(Math.round(((F.has("tw_followers") ? band(Math.log10(Math.max(1, F.v("tw_followers"))), [[3, 3], [4.5, 8], [5.5, 14], [6.3, 19]]) : 0) + (F.has("dev_commits_4w") ? band(F.v("dev_commits_4w"), [[0, 2], [20, 8], [100, 14], [300, 19]]) : 0)) / ((F.has("tw_followers") ? 1 : 0) + (F.has("dev_commits_4w") ? 1 : 0))), `X последователи ${F.v("tw_followers") ?? "?"} · commits/4 седм. ${F.v("dev_commits_4w") ?? "?"}`) : unk("няма данни за общност / разработка"),
    moat: unk("качествена оценка — от AI прегледа само с доказателства"),
  };
  const circ = F.v("circulating"), max = F.v("max_supply"), total = F.v("total_supply");
  const ratio = circ && (max || total) ? circ / (max || total) : null;
  if (ratio) F.calc("circ_ratio", `Дял в обращение (от ${max ? "максималното" : "общото"} предлагане)`, ratio * 100, "%");
  const fdvRatio = F.v("fdv") && F.v("market_cap") ? F.v("fdv") / F.v("market_cap") : null;
  if (fdvRatio) F.calc("fdv_mcap", "FDV / капитализация", fdvRatio);
  const tokenomics = {
    supply_health: ratio ? sub(Math.round((band(ratio, [[0.1, 3], [0.3, 8], [0.6, 13], [0.85, 17], [1, 19]]) + (max ? 2 : -2))), `${f2(ratio * 100, 0)}% в обращение${max ? " · има максимално предлагане" : " · без максимално предлагане (възможна инфлация)"}`) : unk("няма данни за предлагането"),
    unlock_risk: fdvRatio ? sub(band(fdvRatio, [[1, 18], [1.5, 13], [2.5, 8], [5, 3]]), `FDV/капитализация ${f2(fdvRatio)} — колкото по-голямо, толкова повече токени предстои да влязат в обращение (графикът на отключванията не е известен)`) : unk("няма FDV — графикът на отключванията не е известен"),
    staking: unk("няма безплатен източник за стейкинг доходност"),
    distribution: unk("няма безплатен източник за разпределението между притежатели"),
    utility: unk("качествена оценка — от AI прегледа само с доказателства"),
  };
  const sentiment = {
    social: F.has("sentiment_up") ? sub(band(F.v("sentiment_up"), [[40, 4], [60, 10], [75, 15], [90, 19]]), `${F.v("sentiment_up")}% положителни гласове в CoinGecko`) : unk("няма данни"),
    news: unk("новините — от уеб проучване в AI прегледа (с източници)"),
    community: F.has("reddit_subs") || F.has("tw_followers") ? sub(band(Math.log10(Math.max(1, (F.v("reddit_subs") || 0) + (F.v("tw_followers") || 0))), [[3, 3], [4.5, 8], [5.5, 13], [6.5, 19]]), `Reddit ${F.v("reddit_subs") ?? "?"} · X ${F.v("tw_followers") ?? "?"}`) : unk("няма данни за общността"),
    developers: F.has("dev_commits_4w") ? sub(band(F.v("dev_commits_4w"), [[0, 1], [10, 6], [60, 12], [200, 17], [500, 20]]), `${F.v("dev_commits_4w")} commits за 4 седмици`) : unk("няма GitHub данни"),
    narrative: category ? sub(band(category.market_cap_change_24h, [[-8, 3], [-2, 8], [0, 10], [3, 15], [8, 19]]), `категория „${category.name}“ ${f2(category.market_cap_change_24h, 1)}% за 24 ч.`) : fng ? sub(band(fng.value, [[10, 4], [30, 8], [50, 11], [70, 15], [90, 12]]), `Fear & Greed ${fng.value} (${fng.label}) — общо за пазара`) : unk("няма данни"),
  };
  const onchain = {
    network_activity: unk("няма безплатен on-chain източник (активни адреси, транзакции)"),
    whales: unk("няма безплатен on-chain източник (големи притежатели)"),
    exchange_flows: unk("няма безплатен on-chain източник (потоци към борси)"),
    holders: unk("няма безплатен on-chain източник (брой притежатели)"),
    growth: unk("няма безплатен on-chain източник"),
  };
  return { fundamental, tokenomics, sentiment, onchain, marketCap: F.v("market_cap") };
}

/** DeFi protocol (DefiLlama): TVL health, revenue quality, yield sustainability, security, competitive position. */
export function defiDims(F, d) {
  const p = d.p;
  const tvlSeries = p.tvl || [];
  const now = tvlSeries.at(-1)?.totalLiquidityUSD, m3 = tvlSeries.at(-91)?.totalLiquidityUSD;
  F.add({ id: "tvl", label: "TVL (заключена стойност)", value: now, unit: "USD", source: "llama", url: d.url, asOf: tvlSeries.at(-1)?.date ? tvlSeries.at(-1).date * 1000 : null, status: "delayed" });
  const ch = now && m3 ? pct(now, m3) : null;
  if (ch != null) F.calc("tvl_change_90d", "Промяна на TVL за 90 дни", ch, "%");
  const fees30 = d.fees?.total30d ?? null;
  if (fees30 != null) F.add({ id: "fees_30d", label: "Такси за 30 дни", value: fees30, unit: "USD", source: "llama", url: d.url, status: "delayed" });
  const audits = Number(p.audits ?? 0);
  F.add({ id: "audits", label: "Одити (според DefiLlama)", value: audits, source: "llama", url: d.url });
  F.add({ id: "chains", label: "Вериги", value: (p.chains || []).slice(0, 8).join(", ") || null, source: "llama", url: d.url });
  return {
    tvl_health: now ? sub(Math.round((band(Math.log10(now), [[6, 3], [7.5, 8], [9, 15], [10, 19]]) + (ch != null ? band(ch, [[-50, 2], [-15, 7], [0, 11], [20, 16], [60, 20]]) : 10)) / 2), `TVL ≈ ${Math.round(now / 1e6).toLocaleString("en-US")} млн. USD${ch != null ? ` · ${f2(ch, 1)}% за 90 дни` : ""}`) : unk("няма TVL"),
    revenue: fees30 != null && now ? sub(band((fees30 * 12) / now * 100, [[0.1, 3], [1, 8], [5, 14], [15, 19]]), `такси за година ≈ ${f2(((fees30 * 12) / now) * 100, 1)}% от TVL`) : unk("няма данни за таксите"),
    yield: unk("доходността и колко от нея е от реални такси не е налична безплатно"),
    security: sub(audits >= 3 ? 16 : audits === 2 ? 13 : audits === 1 ? 9 : 4, `${audits} одита според DefiLlama (липсата на хак не е проверена)`),
    position: unk("качествена оценка — от AI прегледа само с доказателства"),
  };
}
