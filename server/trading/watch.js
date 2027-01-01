// Nexora Market Watch: a read-only watcher over the scanner, the economic calendar and the account.
// Rules raise the alerts (they work without AI); an optional AI brief summarises the picture in Bulgarian.
// Nothing here places, changes or closes a trade — entries stay with the validated strategies and the Risk Manager.
import crypto from "node:crypto";
import { z } from "zod";
import { jsonFile } from "../jsonfile.js";
import { bus, log } from "../bus.js";
import { lastScan, scanMarkets } from "./runner.js";
import { calendarState, symbolCurrencies } from "./calendar.js";
import { accountSnapshot } from "./engine.js";
import { getRiskConfig } from "./risk.js";
import { mt5Status } from "./mt5.js";
import { qualityReports } from "./data-quality.js";

const hm = z.string().regex(/^\d\d:\d\d$/);
export const WatchSettingsSchema = z.object({
  enabled: z.boolean(),
  newsLeadMin: z.number().int().min(10).max(360), // warn this long before high-impact news
  volSpike: z.number().min(1.2).max(5), // 1h ATR vs its 100-bar median
  lossWarnPct: z.number().int().min(30).max(95), // % of a loss limit used (incl. open risk)
  ai: z.boolean(),
  briefEveryMin: z.number().int().min(30).max(1440),
  maxAiPerDay: z.number().int().min(0).max(96),
  speak: z.boolean(), // Nexora says the alerts out loud in the HUD
  speakMin: z.enum(["warn", "alert"]),
  notify: z.boolean(), // Telegram / Discord for the most serious alerts
  quietStart: hm,
  quietEnd: hm,
});
const DEFAULTS = { enabled: true, newsLeadMin: 60, volSpike: 1.8, lossWarnPct: 70, ai: true, briefEveryMin: 120, maxAiPerDay: 12, speak: true, speakMin: "warn", notify: true, quietStart: "23:00", quietEnd: "08:00" };

const store = jsonFile("market-watch.json", { settings: DEFAULTS, seen: {}, alerts: [], briefs: [], lastRun: null, aiDay: { day: null, count: 0 }, lastBriefAt: 0, aiBackoffUntil: 0, lastBriefError: null, prev: {} });
const S = () => store.get();
const RANK = { info: 0, warn: 1, alert: 2 };
const today = () => new Date().toLocaleDateString("sv-SE");
const hhmm = (t) => new Date(t).toTimeString().slice(0, 5);

export const watchSettings = () => ({ ...DEFAULTS, ...S().settings });
export function setWatchSettings(patch) {
  const next = WatchSettingsSchema.parse({ ...watchSettings(), ...patch });
  S().settings = next;
  store.save();
  return next;
}

export function inQuiet(settings = watchSettings(), now = new Date()) {
  const t = now.toTimeString().slice(0, 5), { quietStart: a, quietEnd: b } = settings;
  if (a === b) return false;
  return a < b ? t >= a && t < b : t >= a || t < b;
}

export function watchState() {
  const st = S();
  const set = watchSettings();
  return {
    settings: set,
    alerts: st.alerts.slice(-80).reverse(),
    unread: st.alerts.filter((a) => !a.ack && RANK[a.level] >= 1).length,
    briefs: st.briefs.slice(-12).reverse(),
    lastRun: st.lastRun,
    ai: { today: st.aiDay.day === today() ? st.aiDay.count : 0, max: set.maxAiPerDay, backoffUntil: st.aiBackoffUntil || null, lastError: st.lastBriefError },
    quiet: inQuiet(set),
    upcoming: upcomingNews(24 * 60).slice(0, 12),
  };
}

export function ackAlerts() {
  for (const a of S().alerts) a.ack = true;
  store.save();
  bus.emit("watch.changed");
}

/** Serious alerts you have not acknowledged yet (for the home screen). */
export const openAlerts = (hours = 12) => S().alerts.filter((a) => !a.ack && a.level !== "info" && Date.now() - a.at < hours * 3600e3);

function watchedSymbols(acct) {
  return [...new Set([...getRiskConfig().allowedSymbols, ...acct.positions.map((p) => p.symbol)])];
}

/** High-impact events in the next `minutes` that touch a watched symbol. */
export function upcomingNews(minutes, now = Date.now(), acct = accountSnapshot()) {
  const syms = watchedSymbols(acct);
  const out = [];
  for (const e of calendarState().events) {
    if (e.impact !== "High" || e.time < now - 5 * 60e3 || e.time > now + minutes * 60e3) continue;
    const symbols = syms.filter((s) => symbolCurrencies(s).includes(e.currency));
    if (!symbols.length) continue;
    const exposed = acct.positions.filter((p) => symbolCurrencies(p.symbol).includes(e.currency)).map((p) => p.symbol);
    out.push({ ...e, symbols, exposed: [...new Set(exposed)], inMin: Math.round((e.time - now) / 60e3) });
  }
  return out;
}

/** The rule part: every alert the current data supports. Pure apart from reading state; dedup happens in runWatch. */
export function detectAlerts({ scan, acct, cfg, settings, now = Date.now(), prev = {}, bridge = null, calendar = calendarState() }) {
  const out = [];
  const add = (key, level, kind, title, text, spoken, symbol = null) => out.push({ key, level, kind, title, text, spoken: spoken || title, symbol });
  const cur = acct.currency || cfg.accountCurrency;

  // news
  for (const e of upcomingNews(settings.newsLeadMin, now, acct)) {
    if (e.inMin < 0) continue;
    const near = e.inMin <= 30;
    const level = e.exposed.length ? (near ? "alert" : "warn") : near ? "warn" : "info";
    const blk = cfg.newsBlackoutMin > 0 ? ` Автоматичните входове са блокирани ±${cfg.newsBlackoutMin} мин.` : "";
    const pos = e.exposed.length ? ` Отворени позиции: ${e.exposed.join(", ")}.` : "";
    add(`news:${e.currency}:${e.title}:${e.time}:${near ? "near" : "far"}:${e.exposed.length ? 1 : 0}`, level, "news", `${e.currency} ${e.title} в ${hhmm(e.time)}`, `След ${e.inMin} мин. · засяга ${e.symbols.join(", ")}.${pos}${blk}`, `След ${e.inMin} минути: ${e.currency} ${e.title}.${e.exposed.length ? ` Имаш отворена позиция по ${e.exposed.join(" и ")}.` : ""}`, e.symbols[0]);
  }
  // only when the copy no longer covers this week (or is over a day old): a refused refresh of a good copy is routine
  if (calendar.error && calendar.stale !== false) add(`cal:error:${Math.floor(now / (6 * 3600e3))}`, "warn", "data", "Календарът не се обновява", `${calendar.error}. ${calendar.coversWeek === false ? "Копието е от предишна седмица — новинарската блокада може да пропусне новини тази седмица." : "Новинарската блокада работи с последното копие."}`);

  // market structure from the scanner
  const exposedSyms = new Set(acct.positions.map((p) => p.symbol));
  for (const row of scan?.rows || []) {
    const h1 = row.tfs?.["1h"], h4 = row.tfs?.["4h"];
    if (h1?.volRatio >= settings.volSpike) {
      add(`vol:${row.symbol}:${Math.floor(now / (4 * 3600e3))}`, exposedSyms.has(row.symbol) ? "warn" : "info", "volatility", `${row.symbol}: волатилността е ×${h1.volRatio}`, `1h ATR е ${h1.volRatio} пъти над обичайното (${h1.atrPct}% от цената).${exposedSyms.has(row.symbol) ? " Имаш отворена позиция — стопът може да се изпълни с приплъзване." : ""}`, `${row.symbol} е необичайно волатилен.`, row.symbol);
    }
    const before = prev[row.symbol];
    if (h4?.regime && before?.regime4h && before.regime4h !== h4.regime) {
      add(`regime:${row.symbol}:${h4.t}:${h4.regime}`, "info", "regime", `${row.symbol} 4h: ${before.regime4h} → ${h4.regime}`, `ADX ${h4.adx} · ATR ${h4.atrPct}%.`, null, row.symbol);
    }
    const n = Object.keys(row.tfs || {}).length;
    if (n >= 2 && Math.abs(row.alignment) === n && before?.alignment !== row.alignment) {
      add(`align:${row.symbol}:${row.alignment}:${h4?.t ?? ""}`, "info", "alignment", `${row.symbol}: всички таймфреймове ${row.alignment > 0 ? "нагоре" : "надолу"}`, "1h, 4h и 1d сочат в една посока.", null, row.symbol);
    }
    for (const sg of row.signals || []) {
      add(`sig:${row.symbol}:${sg.strategy}:${sg.tf}:${row.tfs?.[sg.tf]?.t ?? ""}`, "info", "signal", `${row.symbol} ${sg.tf}: ${sg.side === "buy" ? "купува" : "продава"} по „${sg.strategy}“`, "Условията на стратегията са изпълнени на последната свещ. Strategy Runner решава на затворена свещ и през Risk Manager.", null, row.symbol);
    }
  }

  // account limits
  const day = today();
  if (acct.dailyLimit > 0) {
    const used = ((acct.dailyLoss + acct.openRisk) / acct.dailyLimit) * 100;
    if (used >= settings.lossWarnPct) {
      const lvl = used >= 90 ? "alert" : "warn";
      add(`daily:${day}:${lvl}`, lvl, "risk", `Дневен лимит: ${used.toFixed(0)}% използван`, `Загуба днес ${acct.dailyLoss} + отворен риск ${acct.openRisk} от ${acct.dailyLimit} ${cur}.`, `Внимание. Използвал си ${used.toFixed(0)} процента от дневния лимит на загуба.`);
    }
  }
  if (acct.ddLimit > 0) {
    const used = ((acct.totalLoss + acct.openRisk) / acct.ddLimit) * 100;
    if (used >= settings.lossWarnPct) {
      const lvl = used >= 90 ? "alert" : "warn";
      add(`total:${day}:${lvl}`, lvl, "risk", `Общ лимит: ${used.toFixed(0)}% използван`, `Загуба ${acct.totalLoss} + отворен риск ${acct.openRisk} от ${acct.ddLimit} ${cur}.`, `Внимание. Използвал си ${used.toFixed(0)} процента от общия лимит на загуба.`);
    }
  }
  const naked = acct.positions.filter((p) => !p.sl);
  if (naked.length) add(`nosl:${naked.map((p) => p.id).sort().join(",")}`, "alert", "risk", `${naked.length} позиция без stop loss`, naked.map((p) => `${p.symbol} ${p.side} ${p.lots}`).join(", "), `Внимание. ${naked.length === 1 ? "Една позиция е" : `${naked.length} позиции са`} без стоп лос.`);

  // prop challenge
  const pr = acct.prop;
  if (pr?.target?.reached) add(`prop:target:${day}`, "alert", "prop", `${pr.firm}: целта е постигната`, `Печалба ${pr.target.profit} от ${pr.target.amount} ${cur}. Нови входове са спрени — провери изискванията в ${pr.firm}.`, `Поздравления. Целта на ${pr.firm} е постигната.`);
  else if (pr?.target && pr.target.pct >= 80) add(`prop:near:${day}`, "info", "prop", `${pr.firm}: ${pr.target.pct}% от целта`, `Печалба ${pr.target.profit} от ${pr.target.amount} ${cur}.`);
  if (pr?.consistency && !pr.consistency.ok) add(`prop:cons:${day}`, "warn", "prop", `${pr.firm}: правилото за консистентност не е изпълнено`, `Най-добрият ден е ${pr.consistency.ratioPct}% от печалбата (макс. ${pr.consistency.maxPct}%). Нужна е още печалба в други дни, преди целта да се зачете.`);
  if (pr?.consistency?.dayCap != null && pr.consistency.todayClosed >= pr.consistency.dayCap) add(`prop:cap:${day}`, "warn", "prop", `${pr.firm}: дневният таван за консистентност е достигнат`, `Днес +${pr.consistency.todayClosed} (таван ${pr.consistency.dayCap}). Нови входове днес са спрени.`);

  // data quality (Data Quality Guard)
  for (const q of qualityReports().filter((x) => x.severe)) add(`dq:${q.symbol}:${q.tf}:${Math.floor(now / (6 * 3600e3))}`, "warn", "data", `Лоши данни: ${q.symbol} ${q.tf}`, `${q.issues.join("; ")}. Стратегиите на този пазар не търгуват, докато данните не се оправят.`, `Данните за ${q.symbol} са с лошо качество.`, q.symbol);

  // data / connectivity
  if (cfg.mode === "mt5demo" && bridge && !bridge.connected && acct.positions.length) add(`mt5:off:${Math.floor(now / 3600e3)}`, "alert", "data", "MT5 мостът е офлайн при отворени позиции", "NEXORA не вижда цените и позициите. Стоповете при брокера остават активни.", "Внимание. Връзката с MetaTrader е прекъсната, а имаш отворени позиции.");
  return out;
}

/** Brief without AI: what the scanner and the calendar say, in a few lines. */
export function ruleBrief({ scan, acct, upcoming }) {
  const rows = (scan?.rows || []).filter((r) => r.tfs?.["4h"]?.regime);
  const by = {};
  for (const r of rows) (by[r.tfs["4h"].regime] ||= []).push(r.symbol);
  const bullets = Object.entries(by).map(([k, v]) => `${k}: ${v.join(", ")}`);
  const next = upcoming[0];
  if (next) bullets.push(`Следваща важна новина: ${next.currency} ${next.title} в ${hhmm(next.time)} (${next.symbols.join(", ")})`);
  bullets.push(`Акаунт: ${acct.equity} ${acct.currency} · днес ${acct.todayPnl >= 0 ? "+" : ""}${acct.todayPnl} · ${acct.positions.length} позиции`);
  const headline = next && next.inMin <= 120 ? `След ${next.inMin} минути излиза ${next.currency} ${next.title}.` : `${rows.length} пазара под наблюдение${by["волатилен"] ? `, волатилни: ${by["волатилен"].join(", ")}` : ""}.`;
  return { source: "rules", headline, risk: by["волатилен"] || (next && next.inMin <= 30) ? "medium" : "low", bullets, watch: [] };
}

function remember(alerts) {
  const st = S();
  const now = Date.now();
  for (const [k, t] of Object.entries(st.seen)) if (now - t > 36 * 3600e3) delete st.seen[k];
  const fresh = [];
  for (const a of alerts) {
    if (st.seen[a.key]) continue;
    st.seen[a.key] = now;
    fresh.push({ id: crypto.randomUUID().slice(0, 8), at: now, ack: false, ...a });
  }
  st.alerts.push(...fresh);
  if (st.alerts.length > 300) st.alerts.splice(0, st.alerts.length - 300);
  return fresh;
}

/**
 * One watch pass. Dependencies are injected by the Autopilot (and by tests):
 * aiBrief(context) → { headline, risk, bullets, watch } · aiAvailable() → bool · notify(title, text).
 */
export async function runWatch({ trigger = "schedule", forceBrief = false, aiBrief = null, aiAvailable = () => false, notify = null } = {}) {
  const settings = watchSettings();
  if (!settings.enabled && trigger !== "user") return { skipped: "Market Watch е изключен" };
  const st = S();
  const now = Date.now();
  let scan = lastScan();
  if (!scan || now - scan.at > 20 * 60e3) {
    try {
      scan = await scanMarkets();
    } catch (err) {
      log("warn", "trading", `Market Watch: скенерът не отговори (${err.message})`);
    }
  }
  const cfg = getRiskConfig();
  const acct = accountSnapshot();
  const bridge = cfg.mode === "mt5demo" ? mt5Status() : null;
  const detected = detectAlerts({ scan, acct, cfg, settings, now, prev: st.prev, bridge });
  st.prev = Object.fromEntries((scan?.rows || []).map((r) => [r.symbol, { regime4h: r.tfs?.["4h"]?.regime ?? null, alignment: r.alignment }]));
  const fresh = remember(detected);
  const quiet = inQuiet(settings);
  for (const a of fresh) {
    bus.emit("watch.alert", { alert: a, speak: settings.speak && !quiet && RANK[a.level] >= RANK[settings.speakMin] });
    if (a.level === "alert" && settings.notify && notify) notify(`🛰 Nexora · ${a.title}`, a.text).catch?.(() => {});
  }

  // brief: AI when allowed, otherwise the rule summary
  const upcoming = upcomingNews(12 * 60, now, acct);
  let brief = null;
  const due = forceBrief || now - (st.lastBriefAt || 0) >= settings.briefEveryMin * 60e3 || fresh.some((a) => a.level === "alert");
  if (due) {
    if (st.aiDay.day !== today()) st.aiDay = { day: today(), count: 0 };
    const aiOk = settings.ai && aiBrief && aiAvailable() && st.aiDay.count < settings.maxAiPerDay && now >= (st.aiBackoffUntil || 0);
    if (aiOk) {
      try {
        st.aiDay.count++;
        const ctx = briefContext({ scan, acct, cfg, upcoming, alerts: st.alerts.slice(-15) });
        const r = await aiBrief(ctx);
        brief = { source: "ai", headline: String(r.headline).slice(0, 220), risk: r.risk, bullets: (r.bullets || []).slice(0, 7).map((b) => String(b).slice(0, 240)), watch: (r.watch || []).slice(0, 5) };
        st.lastBriefError = null;
      } catch (err) {
        st.lastBriefError = String(err.message).slice(0, 200);
        // no credit / auth problems will not fix themselves in a minute: pause the AI part for an hour
        st.aiBackoffUntil = now + 3600e3;
        log("warn", "ai", `Market Watch: AI брифингът не мина (${st.lastBriefError}) — продължавам с правилата`);
      }
    }
    brief ||= ruleBrief({ scan, acct, upcoming });
    brief = { id: crypto.randomUUID().slice(0, 8), at: now, trigger, ...brief };
    st.briefs.push(brief);
    if (st.briefs.length > 40) st.briefs.splice(0, st.briefs.length - 40);
    st.lastBriefAt = now;
    bus.emit("watch.brief", { brief, speak: settings.speak && !quiet && (trigger === "user" || brief.risk === "high") });
  }
  st.lastRun = { at: now, trigger, alerts: fresh.length, scanned: scan?.rows?.length ?? 0, scanAt: scan?.at ?? null };
  store.save();
  bus.emit("watch.changed");
  return { alerts: fresh.length, brief: brief ? brief.source : null, scanned: st.lastRun.scanned };
}

/** Compact facts for the AI brief: only data NEXORA really has. */
function briefContext({ scan, acct, cfg, upcoming, alerts }) {
  return {
    now: new Date().toISOString(),
    markets: (scan?.rows || []).map((r) => ({ symbol: r.symbol, alignment: r.alignment, tfs: Object.fromEntries(Object.entries(r.tfs || {}).filter(([, v]) => v.regime).map(([k, v]) => [k, { regime: v.regime, adx: v.adx, atrPct: v.atrPct, volRatio: v.volRatio, last: v.last }])), signals: r.signals })),
    news: upcoming.map((e) => ({ when: new Date(e.time).toISOString(), inMin: e.inMin, currency: e.currency, title: e.title, forecast: e.forecast, previous: e.previous, symbols: e.symbols, exposed: e.exposed })),
    account: { currency: acct.currency, balance: acct.balance, equity: acct.equity, todayPnl: acct.todayPnl, dailyLoss: acct.dailyLoss, dailyLimit: acct.dailyLimit, totalLoss: acct.totalLoss, ddLimit: acct.ddLimit, openRisk: acct.openRisk, positions: acct.positions.map((p) => ({ symbol: p.symbol, side: p.side, lots: p.lots, pnl: p.pnl, sl: p.sl, tp: p.tp })), prop: acct.prop ? { firm: acct.prop.firm, target: acct.prop.target, consistency: acct.prop.consistency } : null },
    newsBlackoutMin: cfg.newsBlackoutMin,
    recentAlerts: alerts.map((a) => `${a.level}: ${a.title}`),
  };
}
