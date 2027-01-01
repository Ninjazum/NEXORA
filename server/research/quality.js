// Research quality — deterministic checks on top of the AI's reading:
//   • independence: two pages count as independent only when they are on different registrable domains AND are not
//     the same text syndicated (a near-identical quote on two sites = one origin, copied)
//   • primary sources: official / statistics / international bodies / academic
//   • freshness: a topic that needs current data needs a source from the last 12 months
//   • semantic support + contradictions come from an AI review (does the quote really back the claim? which findings
//     contradict each other?) — applied here with strict validation, so the AI can only FLAG, never add facts
//   • a quality score 0-100 with the reasons, which also caps the report's confidence
import { sourceType } from "./reliability.js";

// two-label public suffixes (enough for the markets NEXORA works with; unknown ones fall back to the last two labels)
const SUFFIX2 = new Set(["co.uk", "org.uk", "gov.uk", "ac.uk", "ltd.uk", "plc.uk", "com.au", "net.au", "org.au", "gov.au", "edu.au", "co.nz", "govt.nz", "co.jp", "ne.jp", "or.jp", "go.jp", "ac.jp", "com.br", "gov.br", "com.tr", "gov.tr", "com.cn", "gov.cn", "co.in", "gov.in", "co.za", "gov.za", "com.mx", "gob.mx", "com.ar", "co.kr", "go.kr", "com.sg", "gov.sg", "com.hk", "co.il", "gov.il", "com.ua", "gov.ua", "com.pl", "gov.pl", "com.ro", "gov.ro", "com.gr", "gov.gr", "gov.bg", "government.bg", "com.cy", "gov.cy", "europa.eu"]);
export function registrableDomain(hostOrUrl) {
  let h = String(hostOrUrl || "").toLowerCase();
  try {
    if (/^[a-z]+:\/\//.test(h)) h = new URL(h).hostname;
  } catch {}
  h = h.replace(/^www\./, "").replace(/\.$/, "");
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(":") || !h.includes(".")) return h;
  const parts = h.split(".");
  const last2 = parts.slice(-2).join(".");
  return SUFFIX2.has(last2) && parts.length >= 3 ? parts.slice(-3).join(".") : last2;
}
const PRIMARY = new Set(["official", "statistics", "international", "academic"]);
export const isPrimary = (url) => PRIMARY.has(sourceType(url).type);

const words = (s) => String(s || "").toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/).filter((w) => w.length > 2);
/** Near-identical texts (word-set Jaccard ≥ 0.8): the same sentence copied between sites. */
export function sameText(a, b) {
  const A = new Set(words(a)), B = new Set(words(b));
  if (A.size < 5 || B.size < 5) return false;
  let inter = 0;
  for (const w of A) if (B.has(w)) inter++;
  return inter / (A.size + B.size - inter) >= 0.8;
}
/**
 * Group pieces of evidence into independent origins. items: [{ url|domain, quote }]. Same registrable domain → one
 * origin; near-identical quotes on different sites → one origin (syndication). Returns the number of origins and
 * the groups (lists of item indexes).
 */
export function independentOrigins(items) {
  const parent = items.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  const join = (a, b) => (parent[find(a)] = find(b));
  const dom = items.map((x) => registrableDomain(x.domain || x.url || ""));
  for (let i = 0; i < items.length; i++)
    for (let j = i + 1; j < items.length; j++) if ((dom[i] && dom[i] === dom[j]) || (items[i].quote && items[j].quote && sameText(items[i].quote, items[j].quote))) join(i, j);
  const groups = new Map();
  items.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) || []), i]));
  return { count: groups.size, groups: [...groups.values()] };
}

/** Is there a recent enough source for a topic that needs current data? */
export function freshness({ needsCurrent, sources, now = Date.now() }) {
  const dates = sources.map((s) => Date.parse(s.modified || s.published || "")).filter(Number.isFinite);
  const newest = dates.length ? Math.max(...dates) : null;
  const yearAgo = now - 365 * 86400e3;
  const ok = !needsCurrent || (newest != null && newest >= yearAgo);
  return {
    needsCurrent: Boolean(needsCurrent),
    newest: newest ? new Date(newest).toISOString() : null,
    undated: sources.length - dates.length,
    ok,
    warning: ok ? null : newest ? `темата изисква актуални данни, а най-новият източник е от ${new Date(newest).toISOString().slice(0, 10)} (над 12 месеца)` : "темата изисква актуални данни, а нито един източник няма дата",
  };
}

/**
 * Apply the AI review to the findings with strict validation. review: { support: [{ i, verdict }], conflicts: [{ a, b, why }] }
 * verdict: supports | partial | not_supported. Returns { kept, droppedIdx, conflicts } — kept findings carry
 * support, disputed, conflictsWith (indexes into the ORIGINAL list). Conflicts only between different origins.
 */
export function applyReview(findings, review, pageOf = () => null) {
  const n = findings.length;
  const okIdx = (i) => Number.isInteger(i) && i >= 0 && i < n;
  const support = new Map();
  for (const s of review?.support || []) if (okIdx(s.i) && ["supports", "partial", "not_supported"].includes(s.verdict)) support.set(s.i, s.verdict);
  const conflicts = [];
  for (const c of review?.conflicts || []) {
    if (!okIdx(c.a) || !okIdx(c.b) || c.a === c.b) continue;
    const da = registrableDomain(pageOf(findings[c.a])?.domain || ""), db = registrableDomain(pageOf(findings[c.b])?.domain || "");
    if (da && da === db) continue; // one site disagreeing with itself is an inconsistency, not two sides
    if (conflicts.some((x) => (x.a === c.a && x.b === c.b) || (x.a === c.b && x.b === c.a))) continue;
    conflicts.push({ a: c.a, b: c.b, why: String(c.why || "").slice(0, 300) });
  }
  const droppedIdx = [...support.entries()].filter(([, v]) => v === "not_supported").map(([i]) => i);
  const kept = findings
    .map((f, i) => ({ ...f, idx: i, support: support.get(i) || "unchecked" }))
    .filter((f) => f.support !== "not_supported")
    .map((f) => {
      const w = conflicts.filter((c) => c.a === f.idx || c.b === f.idx).map((c) => (c.a === f.idx ? c.b : c.a)).filter((j) => !droppedIdx.includes(j));
      return { ...f, disputed: w.length > 0, conflictsWith: w };
    });
  return { kept, droppedIdx, conflicts: conflicts.filter((c) => !droppedIdx.includes(c.a) && !droppedIdx.includes(c.b)) };
}

/** Quality 0-100 with the reasons (deterministic). */
export function qualityScore({ sources, claims, fresh, dropped = 0, semanticChecked = false }) {
  const reasons = [];
  if (!claims.length) return { score: 0, level: "low", reasons: ["няма потвърдени твърдения"] };
  const avgRel = sources.reduce((a, s) => a + (s.reliability?.score ?? 45), 0) / Math.max(1, sources.length);
  let score = (avgRel / 100) * 35;
  reasons.push(`средна надеждност на източниците ${Math.round(avgRel)}/100 → ${Math.round(score)} т.`);
  const origins = independentOrigins(sources.map((s) => ({ domain: s.domain || s.url }))).count;
  const ind = (Math.min(origins, 5) / 5) * 20;
  score += ind;
  reasons.push(`${origins} независими източника → ${Math.round(ind)} т. (макс. при 5)`);
  const prim = sources.filter((s) => isPrimary(s.url)).length;
  const p = Math.min(1, prim / 2) * 15;
  score += p;
  reasons.push(prim ? `${prim} първоизточника (официален / статистика / научен) → ${Math.round(p)} т.` : "няма първоизточник → 0 т.");
  const corroborated = claims.filter((c) => (c.otherSourcesOnQuestion || 0) > 0).length / claims.length;
  score += corroborated * 10;
  reasons.push(`${Math.round(corroborated * 100)}% от твърденията имат и друг независим източник по въпроса → ${Math.round(corroborated * 10)} т.`);
  if (semanticChecked) {
    const full = claims.filter((c) => c.support === "supports").length / claims.length;
    score += full * 10;
    reasons.push(`${Math.round(full * 100)}% от цитатите напълно подкрепят твърдението → ${Math.round(full * 10)} т.`);
  } else reasons.push("смисловата проверка не беше налична → 0 т.");
  if (fresh.ok) {
    score += 10;
    reasons.push(fresh.needsCurrent ? "има източник от последните 12 месеца → 10 т." : "темата не изисква най-нови данни → 10 т.");
  } else reasons.push(`${fresh.warning} → 0 т.`);
  const disputed = claims.filter((c) => c.disputed).length;
  if (disputed) {
    const pen = Math.min(15, disputed * 5);
    score -= pen;
    reasons.push(`${disputed} оспорени твърдения (източниците си противоречат) → −${pen} т.`);
  }
  const weakOnly = claims.filter((c) => c.weakSource && !(c.otherSourcesOnQuestion > 0)).length;
  if (weakOnly) {
    const pen = Math.min(10, weakOnly * 3);
    score -= pen;
    reasons.push(`${weakOnly} твърдения само от слаб източник → −${pen} т.`);
  }
  if (dropped) reasons.push(`${dropped} твърдения без доказателство са махнати (не влизат в оценката)`);
  score = Math.max(0, Math.min(100, Math.round(score)));
  return { score, level: score >= 70 ? "high" : score >= 45 ? "medium" : "low", reasons };
}
