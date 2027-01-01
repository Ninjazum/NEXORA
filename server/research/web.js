// Web Research Engine — the part of NEXORA that looks at the real internet.
//   search(query)   → results from the first provider that works: Tavily or Brave (if you add a key) · Google Search
//                     through Gemini grounding (only if your key has quota for it) · DuckDuckGo (no key, rate-limited)
//   openPage(url)   → readable text, title, publication / update dates, links and public contacts of one page
// Rules: only public http(s) addresses (SSRF guard), daily quotas you control, every search and page read is logged,
// page content is UNTRUSTED data (it reaches the AI marked as such), and nothing is ever invented — when every
// provider fails you get the reasons, not results.
import { z } from "zod";
import { db, uid, kvGet, kvSet } from "../core/db.js";
import { bus, log } from "../bus.js";
import { safeFetch, assertPublicUrl } from "../core/netguard.js";
import { geminiEnabled, geminiGroundedSearch } from "../ai-gemini.js";
import { gatewaySettings } from "../ai-gateway.js";
import { currentActor } from "../core/memory.js";
import { sourceType } from "./reliability.js";

const UA = "Mozilla/5.0 (compatible; NEXORA-Research/1.0; +local)";
const BRAVE_URL = () => process.env.NEXORA_BRAVE_URL || "https://api.search.brave.com/res/v1/web/search";
const DDG_URL = () => process.env.NEXORA_DDG_URL || "https://html.duckduckgo.com/html/";
const braveKey = () => String(process.env.BRAVE_SEARCH_API_KEY || "").trim();
const TAVILY_URL = () => process.env.NEXORA_TAVILY_URL || "https://api.tavily.com/search";
const tavilyKey = () => String(process.env.TAVILY_API_KEY || "").trim();

const Settings = z.object({
  providers: z.object({ tavily: z.boolean(), brave: z.boolean(), gemini: z.boolean(), duckduckgo: z.boolean() }),
  searchesPerDay: z.number().int().min(1).max(5000),
  pagesPerDay: z.number().int().min(1).max(20000),
  deepPerDay: z.number().int().min(0).max(200),
  region: z.string().max(10), // DuckDuckGo region, e.g. "bg-bg", "" = worldwide
});
const DEFAULTS = { providers: { tavily: true, brave: true, gemini: true, duckduckgo: true }, searchesPerDay: 150, pagesPerDay: 400, deepPerDay: 12, region: "" };
export const researchSettings = () => ({ ...DEFAULTS, ...kvGet("research.settings", {}), providers: { ...DEFAULTS.providers, ...(kvGet("research.settings", {}).providers || {}) } });
export function setResearchSettings(patch) {
  const cur = researchSettings();
  const next = Settings.parse({ ...cur, ...patch, providers: { ...cur.providers, ...(patch.providers || {}) } });
  kvSet("research.settings", next);
  bus.emit("research.changed");
  return next;
}

// ── quotas & history ─────────────────────────────────────────
const dayStart = () => new Date(new Date().setHours(0, 0, 0, 0)).getTime();
export const usedToday = (kind) => db.prepare("SELECT COUNT(*) n FROM web_log WHERE kind = ? AND at >= ?").get(kind, dayStart()).n;
function logWeb(kind, query, { provider = null, ok = true, results = 0, error = null } = {}) {
  db.prepare("INSERT INTO web_log (id, kind, query, provider, ok, results, error, by, at) VALUES (?,?,?,?,?,?,?,?,?)").run(uid(10), kind, String(query).slice(0, 500), provider, ok ? 1 : 0, results, error ? String(error).slice(0, 300) : null, currentActor().owner ? "ти" : currentActor().name, Date.now());
}
export class WebQuotaError extends Error {}
/** Every search provider failed or is resting — temporary; research waits and tries again. */
export class SearchUnavailable extends Error {}
function checkQuota(kind) {
  const s = researchSettings();
  const limit = kind === "search" ? s.searchesPerDay : s.pagesPerDay;
  if (usedToday(kind) >= limit) throw new WebQuotaError(`дневният лимит от ${limit} ${kind === "search" ? "търсения" : "отворени страници"} е достигнат (Nexora › Проучвания › Лимити)`);
}
export const webHistory = (limit = 50) => db.prepare("SELECT * FROM web_log ORDER BY at DESC LIMIT ?").all(limit);

/** Which search providers can be used right now, in order. Gemini grounding is skipped when it would cost money. */
export function searchProviders() {
  const s = researchSettings();
  const g = gatewaySettings();
  const out = [];
  if (s.providers.tavily && tavilyKey()) out.push("tavily");
  if (s.providers.brave && braveKey()) out.push("brave");
  if (s.providers.gemini && geminiEnabled() && (g.geminiTier === "free" || g.allowPaid) && !(groundingDown()?.until > Date.now())) out.push("gemini");
  if (s.providers.duckduckgo && !(kvGet("research.ddgDown", null)?.until > Date.now())) out.push("duckduckgo");
  return out;
}

// ── search providers ─────────────────────────────────────────
const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
};
async function viaTavily(query, count) {
  const res = await fetch(TAVILY_URL(), { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${tavilyKey()}` }, body: JSON.stringify({ query, max_results: count, search_depth: "basic", include_answer: false }), signal: AbortSignal.timeout(20000) });
  if (res.status === 429 || res.status === 432 || res.status === 433) throw new Error(`Tavily: лимитът на плана е изчерпан (HTTP ${res.status})`);
  if (!res.ok) throw new Error(`Tavily HTTP ${res.status}`);
  const j = await res.json();
  return { results: (j.results || []).map((r) => ({ title: r.title, url: r.url, snippet: String(r.content || "").slice(0, 400), published: r.published_date || null })) };
}
async function viaBrave(query, count) {
  const res = await fetch(`${BRAVE_URL()}?${new URLSearchParams({ q: query, count: String(count) })}`, { headers: { accept: "application/json", "x-subscription-token": braveKey() }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Brave HTTP ${res.status}`);
  const j = await res.json();
  return { results: (j.web?.results || []).map((r) => ({ title: r.title, url: r.url, snippet: stripTags(r.description || ""), published: r.page_age || null })) };
}
/** Google redirect links from grounding → the real page address (one hop, no page download). */
async function resolveRedirect(uri) {
  try {
    const u = await assertPublicUrl(uri);
    const res = await fetch(u, { method: "HEAD", redirect: "manual", signal: AbortSignal.timeout(8000), headers: { "user-agent": UA } });
    const loc = res.headers.get("location");
    return loc ? new URL(loc, u).toString() : uri;
  } catch {
    return uri;
  }
}
// Google Search through Gemini can be unavailable for a key (no free quota for grounding): pause just that provider
export const groundingDown = () => kvGet("research.groundingDown", null);
async function viaGemini(query) {
  let r;
  try {
    r = await geminiGroundedSearch(query);
  } catch (err) {
    if ([429, 403, 400].includes(err.status)) {
      const until = Date.now() + (err.status === 429 ? 6 : 24) * 3600e3;
      kvSet("research.groundingDown", { until, why: err.status === 429 ? "няма квота за търсене в Google за този ключ/план" : String(err.message).slice(0, 160) });
      throw new Error(`Google търсене през Gemini не е достъпно (${err.status === 429 ? "квота 0 за този ключ" : err.status}) — пауза до ${new Date(until).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit" })}`);
    }
    throw err;
  }
  const urls = await Promise.all(r.sources.map((s) => (/grounding-api-redirect|vertexaisearch/.test(s.uri) ? resolveRedirect(s.uri) : s.uri)));
  const seen = new Set();
  const results = r.sources
    .map((s, i) => ({ title: s.title || host(urls[i]), url: urls[i], snippet: s.snippet, published: null }))
    .filter((x) => !seen.has(x.url) && seen.add(x.url));
  // Gemini's own answer is an AI summary of the sources — labelled so, never used as evidence by itself
  return { results, aiSummary: r.text, queries: r.queries };
}
// DuckDuckGo blocks bursts: at most one request every 6 s, and a 30-minute rest after it asks for a robot check
let ddgLast = 0;
async function viaDuckDuckGo(query, count, region) {
  const wait = ddgLast + 6000 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  ddgLast = Date.now();
  const res = await fetch(DDG_URL(), { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": UA, accept: "text/html" }, body: new URLSearchParams({ q: query, ...(region ? { kl: region } : {}) }), signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`DuckDuckGo HTTP ${res.status}`);
  const html = await res.text();
  const results = [];
  const re = /<a[^>]+class="[^"]*result__a[^"]*"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)<\/a>[\s\S]*?(?:<a[^>]+class="[^"]*result__snippet[^"]*"[^>]*>([\s\S]*?)<\/a>)?/g;
  let m;
  while ((m = re.exec(html)) && results.length < count) {
    let url = decodeEntities(m[1]);
    const uddg = url.match(/[?&]uddg=([^&]+)/);
    if (uddg) url = decodeURIComponent(uddg[1]);
    if (url.startsWith("//")) url = `https:${url}`;
    if (!/^https?:\/\//.test(url) || /duckduckgo\.com\/y\.js/.test(url)) continue; // ads
    results.push({ title: stripTags(m[2]), url, snippet: stripTags(m[3] || ""), published: null });
  }
  if (!results.length && (res.status === 202 || /anomaly|captcha/i.test(html))) {
    kvSet("research.ddgDown", { until: Date.now() + 30 * 60e3, why: "поиска проверка за робот" });
    throw new Error("DuckDuckGo поиска проверка за робот — почивка 30 мин. (добави TAVILY_API_KEY за надеждно търсене)");
  }
  return { results };
}

/**
 * Search the web. Returns { query, provider, results: [{ title, url, domain, snippet, published }], aiSummary?, tried }.
 * Throws when no provider works — with each provider's reason.
 */
export async function webSearch(query, { count = 8 } = {}) {
  const q = String(query || "").trim().slice(0, 300);
  if (q.length < 2) throw new Error("Празна заявка за търсене.");
  checkQuota("search");
  const providers = searchProviders();
  if (!providers.length) throw new SearchUnavailable("няма достъпен доставчик за търсене в момента (DuckDuckGo почива или всички са изключени) — добави TAVILY_API_KEY или опитай по-късно");
  const tried = [];
  for (const p of providers) {
    try {
      const r = p === "tavily" ? await viaTavily(q, count) : p === "brave" ? await viaBrave(q, count) : p === "gemini" ? await viaGemini(q) : await viaDuckDuckGo(q, count, researchSettings().region);
      if (!r.results.length) {
        tried.push(`${p}: 0 резултата`);
        continue;
      }
      // a first label of each result by the kind of site (official, statistics, media, forum…); a full check needs the page
      const results = r.results.slice(0, count).map((x) => {
        const st = sourceType(x.url);
        return { ...x, domain: host(x.url), sourceKind: st.label, trust: st.base };
      });
      logWeb("search", q, { provider: p, results: results.length });
      bus.emit("research.changed");
      return { query: q, provider: p, at: Date.now(), results, ...(r.aiSummary ? { aiSummary: r.aiSummary } : {}), tried };
    } catch (err) {
      tried.push(`${p}: ${err.message}`);
    }
  }
  logWeb("search", q, { ok: false, error: tried.join(" · ") });
  throw new SearchUnavailable(`търсенето не успя — ${tried.join(" · ")}`);
}

// ── reading a page ───────────────────────────────────────────
const ENT = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ndash: "–", mdash: "—", hellip: "…", laquo: "«", raquo: "»", bdquo: "„", ldquo: "“", rdquo: "”", euro: "€", copy: "©" };
export const decodeEntities = (s) => String(s).replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => (e[0] === "#" ? String.fromCodePoint(e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : Number(e.slice(1))) : ENT[e.toLowerCase()] ?? m));
const stripTags = (s) => decodeEntities(String(s).replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

/** Readable text of an HTML page (main/article first; scripts, menus and forms removed). */
export function htmlToText(html) {
  let h = String(html).replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|noscript|svg|template|iframe|canvas)\b[\s\S]*?<\/\1>/gi, " ");
  const main = h.match(/<(article|main)\b[\s\S]*?<\/\1>/i)?.[0];
  if (main && stripTags(main).length > 400) h = main;
  h = h.replace(/<(nav|footer|aside|form|header)\b[\s\S]*?<\/\1>/gi, " ");
  h = h.replace(/<li\b[^>]*>/gi, "\n• ").replace(/<(br|hr)\b[^>]*>/gi, "\n").replace(/<\/(p|div|h[1-6]|tr|section|article|li|ul|ol|table|blockquote)>/gi, "\n");
  h = h.replace(/<(td|th)\b[^>]*>/gi, " | ").replace(/<[^>]+>/g, " ");
  return decodeEntities(h).split("\n").map((l) => l.replace(/[ \t ]+/g, " ").trim()).filter((l) => l && l !== "•" && l !== "|").join("\n").replace(/\n{3,}/g, "\n\n");
}
const meta = (html, names) => {
  for (const n of names) {
    const m = html.match(new RegExp(`<meta[^>]+(?:property|name|itemprop)=["']${n}["'][^>]*content=["']([^"']+)["']`, "i")) || html.match(new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]*(?:property|name|itemprop)=["']${n}["']`, "i"));
    if (m) return decodeEntities(m[1]).trim();
  }
  return null;
};
const isoOrNull = (s) => {
  if (!s) return null;
  const t = Date.parse(s);
  return Number.isFinite(t) && t > Date.parse("1995-01-01") && t < Date.now() + 2 * 86400e3 ? new Date(t).toISOString() : null;
};
// a <time> element is the article date only when there is exactly one (a listing page has many — none of them is "the" date)
const singleTime = (html) => {
  const all = [...html.matchAll(/<time[^>]+datetime=["']([^"']+)["']/gi)];
  return all.length === 1 ? all[0][1] : null;
};
function pageDates(html) {
  const ld = (k) => html.match(new RegExp(`"${k}"\\s*:\\s*"([^"]+)"`))?.[1];
  const published = isoOrNull(meta(html, ["article:published_time", "datePublished", "pubdate", "publish-date", "date", "DC.date.issued", "og:published_time"]) || ld("datePublished") || singleTime(html));
  const modified = isoOrNull(meta(html, ["article:modified_time", "og:updated_time", "dateModified", "last-modified"]) || ld("dateModified"));
  return { published, modified };
}
function charsetOf(contentType, bytes) {
  const fromHeader = /charset=([\w-]+)/i.exec(contentType || "")?.[1];
  if (fromHeader) return fromHeader.toLowerCase();
  const head = Buffer.from(bytes.slice(0, 2048)).toString("latin1");
  return (/<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] || "utf-8").toLowerCase();
}

/** What can be OBSERVED in a page's HTML (used by the Website Analyzer). Absence on one page ≠ absence on the site. */
export function siteFeatures(html, url = "") {
  const h = String(html);
  const forms = [...h.matchAll(/<form\b[\s\S]*?<\/form>/gi)].map((m) => m[0]);
  const has = (re) => re.test(h);
  const years = [...h.matchAll(/(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?(20\d\d)/gi)].map((m) => +m[1]);
  return {
    https: String(url).startsWith("https:"),
    forms: forms.length,
    contactForm: forms.some((f) => /type=["']?email|<textarea/i.test(f) && !/type=["']?password/i.test(f)),
    mobileViewport: has(/<meta[^>]+name=["']viewport["']/i),
    chat: ["tawk.to", "intercom", "crisp.chat", "livechatinc", "tidio", "zdassets", "hs-scripts", "jivosite", "smartsupp", "drift.com", "customerchat", "chatra", "olark"].filter((k) => h.includes(k)),
    booking: ["calendly", "booksy", "simplybook", "setmore", "acuityscheduling", "fresha", "bookingkit", "superdoc", "cal.com"].filter((k) => h.includes(k)),
    bookingWords: has(/запази\s+час|запишете\s+час|онлайн\s+(?:резервация|записване)|book\s+(?:now|online|an?\s+appointment)/i),
    whatsapp: has(/wa\.me\/|api\.whatsapp\.com/i),
    viber: has(/viber:\/\//i),
    analytics: ["googletagmanager", "google-analytics", "gtag(", "fbq("].filter((k) => h.includes(k)),
    cms: has(/wp-content|wp-includes/i) ? "WordPress" : has(/cdn\.shopify\.com/i) ? "Shopify" : has(/wixstatic|wix\.com/i) ? "Wix" : has(/squarespace/i) ? "Squarespace" : null,
    copyrightYear: years.length ? Math.max(...years) : null,
  };
}

const pageCache = new Map(); // url → { at, page }
const MAX_BYTES = 3_000_000;
/**
 * Read one public page. Returns { url, finalUrl, title, description, published, modified, lang, text, links, contacts,
 * fetchedAt, status }. text is capped at maxChars. Cached for 30 minutes.
 */
export async function openPage(rawUrl, { maxChars = 20000 } = {}) {
  const url = String(rawUrl || "").trim();
  const hit = pageCache.get(url);
  if (hit && Date.now() - hit.at < 30 * 60e3) return { ...hit.page, text: hit.page.text.slice(0, maxChars), cached: true };
  checkQuota("page");
  try {
    const res = await safeFetch(url, { headers: { "user-agent": UA, accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5", "accept-language": "bg,en;q=0.8" }, signal: AbortSignal.timeout(20000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const type = res.headers.get("content-type") || "";
    if (!/text\/html|xhtml|text\/plain|application\/json|xml/i.test(type)) throw new Error(`неподдържан тип съдържание (${type.split(";")[0] || "?"})`);
    const len = Number(res.headers.get("content-length") || 0);
    if (len > MAX_BYTES) throw new Error(`страницата е твърде голяма (${Math.round(len / 1e6)} MB)`);
    const buf = new Uint8Array(await res.arrayBuffer()).slice(0, MAX_BYTES);
    let html;
    try {
      html = new TextDecoder(charsetOf(type, buf)).decode(buf);
    } catch {
      html = new TextDecoder("utf-8").decode(buf);
    }
    const finalUrl = res.url || url;
    const isHtml = /html|xml/i.test(type);
    const text = isHtml ? htmlToText(html) : html;
    const links = isHtml
      ? [...new Set([...html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)].map((m) => {
          try {
            return new URL(decodeEntities(m[1]), finalUrl).toString();
          } catch {
            return null;
          }
        }).filter((u) => u && /^https?:/.test(u)))].slice(0, 120)
      : [];
    const contacts = isHtml
      ? {
          emails: [...new Set([...html.matchAll(/mailto:([^"'?\s>]+)/gi)].map((m) => decodeURIComponent(m[1]).toLowerCase()))].slice(0, 10),
          phones: [...new Set([...html.matchAll(/tel:([+\d\s()\-./]{6,25})/gi)].map((m) => m[1].replace(/\s+/g, " ").trim()))].slice(0, 10),
        }
      : { emails: [], phones: [] };
    const page = {
      url, finalUrl, status: res.status,
      title: isHtml ? stripTags(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "") || meta(html, ["og:title"]) || host(finalUrl) : host(finalUrl),
      description: isHtml ? meta(html, ["description", "og:description"]) : null,
      lang: isHtml ? html.match(/<html[^>]+lang=["']?([\w-]+)/i)?.[1] || null : null,
      ...(isHtml ? pageDates(html) : { published: null, modified: null }),
      lastModifiedHeader: isoOrNull(res.headers.get("last-modified")),
      features: isHtml ? siteFeatures(html, finalUrl) : null,
      text: text.slice(0, 200_000),
      links, contacts,
      fetchedAt: Date.now(),
    };
    pageCache.set(url, { at: Date.now(), page });
    if (pageCache.size > 200) pageCache.delete(pageCache.keys().next().value);
    logWeb("page", url, { provider: host(finalUrl), results: 1 });
    return { ...page, text: page.text.slice(0, maxChars) };
  } catch (err) {
    if (!(err instanceof WebQuotaError)) logWeb("page", url, { ok: false, error: err.message });
    throw new Error(`страницата не се отвори: ${err.message}`);
  }
}

/** Status for the screen and Production Validation. */
export function webStatus() {
  const s = researchSettings();
  const gd = groundingDown();
  const dd = kvGet("research.ddgDown", null);
  return { settings: s, providers: searchProviders(), braveKey: Boolean(braveKey()), tavilyKey: Boolean(tavilyKey()), ddgDown: dd && dd.until > Date.now() ? dd : null, today: { searches: usedToday("search"), pages: usedToday("page") }, geminiTier: gatewaySettings().geminiTier, groundingDown: gd && gd.until > Date.now() ? gd : null };
}
export const _test = { viaDuckDuckGo, pageDates };
