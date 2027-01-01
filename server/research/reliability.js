// Source reliability — how much a page can be trusted, as a score 0-100 with the REASONS (no black box).
// Signals: the kind of source (official / statistics / international body / academic / wire & major news / industry
// data / company / forum & social / unknown), the page itself (date, author, https, citations of primary sources,
// enough text, affiliate / SEO-list patterns) and — in research — whether other independent sources say the same.
// A score is guidance for weighing sources, not proof: even an official page can be outdated.

const host = (u) => {
  try {
    return new URL(u).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
};
const ends = (h, list) => list.some((d) => h === d || h.endsWith(`.${d}`));
const OFFICIAL_TLD = /(^|\.)(gov|gouv|gob|govt|gv|government|mil)(\.[a-z]{2,3})?$|\.gov\.[a-z]{2}$|\.int$|(^|\.)europa\.eu$|\.admin\.ch$|\.bund\.de$|\.gc\.ca$/;
const STATS = ["eurostat.ec.europa.eu", "nsi.bg", "destatis.de", "ons.gov.uk", "census.gov", "bls.gov", "insee.fr", "istat.it", "ine.es", "statistik.at", "stat.gov.pl", "insse.ro", "statistics.gr", "e-stat.go.jp"];
const CENTRAL_BANKS = ["ecb.europa.eu", "bnb.bg", "federalreserve.gov", "bankofengland.co.uk", "boj.or.jp", "bundesbank.de", "banque-france.fr", "snb.ch", "rba.gov.au", "bis.org"];
const INTL = ["who.int", "imf.org", "worldbank.org", "oecd.org", "un.org", "wto.org", "ilo.org", "unctad.org", "iea.org", "europa.eu"];
const ACADEMIC = ["nature.com", "science.org", "sciencedirect.com", "springer.com", "wiley.com", "nih.gov", "ncbi.nlm.nih.gov", "pubmed.ncbi.nlm.nih.gov", "jstor.org", "thelancet.com", "nejm.org", "ssrn.com", "researchgate.net"];
const PREPRINT = ["arxiv.org", "medrxiv.org", "biorxiv.org"];
const NEWS_TOP = ["reuters.com", "apnews.com", "bloomberg.com", "ft.com", "wsj.com", "economist.com", "bbc.com", "bbc.co.uk", "nytimes.com", "theguardian.com", "dw.com", "afp.com", "lemonde.fr", "faz.net", "spiegel.de", "handelsblatt.com", "nikkei.com", "cnbc.com", "washingtonpost.com", "politico.eu", "euronews.com", "bnr.bg", "bta.bg", "capital.bg", "dnevnik.bg", "mediapool.bg"];
const NEWS_OK = ["morningstar.com", "test.de", "which.co.uk", "consumerreports.org", "kiplinger.com", "nerdwallet.com", "zeit.de", "sueddeutsche.de", "tagesschau.de", "lefigaro.fr", "elpais.com", "corriere.it", "forbes.com", "businessinsider.com", "techcrunch.com", "theverge.com", "wired.com", "cnn.com", "marketwatch.com", "yahoo.com", "investopedia.com", "24chasa.bg", "novini.bg", "btvnovinite.bg", "nova.bg", "offnews.bg", "investor.bg", "fxstreet.com", "investing.com", "tradingeconomics.com", "statista.com", "similarweb.com", "shopify.com", "hubspot.com"];
const UGC = ["reddit.com", "quora.com", "medium.com", "substack.com", "blogspot.com", "wordpress.com", "tumblr.com", "facebook.com", "x.com", "twitter.com", "tiktok.com", "youtube.com", "instagram.com", "pinterest.com", "linkedin.com", "telegram.org", "t.me", "fandom.com", "wikihow.com", "answers.com", "stackexchange.com"];
const WIKI = ["wikipedia.org"];

/** The kind of source by its address alone (used for quick labels on search results). */
export function sourceType(url) {
  const h = host(url);
  if (!h) return { type: "unknown", label: "неизвестен", base: 40 };
  if (ends(h, STATS)) return { type: "statistics", label: "статистически институт", base: 92 };
  if (ends(h, CENTRAL_BANKS)) return { type: "official", label: "централна банка", base: 92 };
  if (OFFICIAL_TLD.test(h)) return { type: "official", label: "държавен / официален", base: 88 };
  if (ends(h, INTL)) return { type: "international", label: "международна организация", base: 88 };
  if (ends(h, ACADEMIC) || /(^|\.)(edu|ac)(\.[a-z]{2})?$/.test(h) || /\.edu\.[a-z]{2}$/.test(h)) return { type: "academic", label: "научен / университет", base: 82 };
  if (ends(h, PREPRINT)) return { type: "preprint", label: "научен препринт (нерецензиран)", base: 65 };
  if (ends(h, NEWS_TOP)) return { type: "news", label: "голяма медия / агенция", base: 78 };
  if (ends(h, NEWS_OK)) return { type: "media", label: "медия / данни за бранша", base: 62 };
  if (ends(h, WIKI)) return { type: "encyclopedia", label: "енциклопедия (провери първоизточника)", base: 60 };
  if (ends(h, UGC) || /^(forum|forums|community|board)\./.test(h)) return { type: "ugc", label: "форум / социална мрежа / блог платформа", base: 30 };
  return { type: "unknown", label: "непознат сайт", base: 45 };
}

/**
 * Full assessment of a read page: { score, level: high|medium|low, type, label, reasons: [..] }.
 * page: { url|finalUrl, title, text, published, modified, links, author? } (from openPage); opts.current: the topic
 * needs recent data (then old pages lose points).
 */
export function assessSource(page, { current = false, now = Date.now() } = {}) {
  const url = page.finalUrl || page.url || "";
  const t = sourceType(url);
  let score = t.base;
  const reasons = [`вид: ${t.label} (${t.base})`];
  const adj = (n, why) => {
    score += n;
    reasons.push(`${n > 0 ? "+" : ""}${n} ${why}`);
  };
  if (url.startsWith("http:")) adj(-8, "без HTTPS");
  const date = Date.parse(page.modified || page.published || "");
  if (!Number.isFinite(date)) adj(-5, "без дата на публикуване");
  else {
    const years = (now - date) / (365 * 86400e3);
    if (current && years > 2) adj(-15, `старо за актуална тема (${Math.floor(years)} г.)`);
    else if (current && years > 1) adj(-7, "над година старо");
    else if (years <= 1) adj(3, "скорошно");
  }
  const text = String(page.text || "");
  if (text.length < 600) adj(-8, "почти няма текст");
  const html = String(page.title || "") + " " + text.slice(0, 3000);
  if (/\b(top|best)\s+\d{1,2}\b|\bтоп\s+\d{1,2}\b|\b\d{1,2}\s+(best|най-добри)\b/i.test(page.title || "")) adj(-10, "„топ N“ списък (често рекламен)");
  if (/affiliate|sponsored|партньорска връзка|платена публикация|commission|#ad\b/i.test(html)) adj(-12, "реклама / партньорски връзки");
  const links = Array.isArray(page.links) ? page.links : [];
  const primary = links.filter((l) => ["statistics", "official", "international", "academic"].includes(sourceType(l).type)).length;
  if (primary >= 2) adj(6, `цитира първоизточници (${primary})`);
  if (/(?:^|\s)(?:[Bb]y|[Аа]втор|[Aa]uthor|[Vv]on|[Pp]ar)\s*[:\-]?\s+[A-ZА-Я][\p{L}.'-]+\s+[A-ZА-Я][\p{L}.'-]+/u.test(text.slice(0, 2000)) || page.author) adj(3, "посочен автор");
  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, level: score >= 75 ? "high" : score >= 50 ? "medium" : "low", type: t.type, label: t.label, reasons };
}
export const LEVEL_BG = { high: "надежден", medium: "среден", low: "слаб" };
