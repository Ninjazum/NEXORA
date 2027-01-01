// Creative library (AI-generated or written by you) with a deterministic policy check, and A/B experiments
// decided by a two-proportion z-test — never by "looks better".
import { db, uid } from "../core/db.js";
import { adsDb } from "./store.js";

// ── compliance: ad-policy red flags (Meta / TikTok) and length limits ──
// \b does not work with Cyrillic in JS → "^" = a Unicode-aware start-of-word boundary
const rx = (src) => new RegExp(src.replaceAll("^", String.raw`(?<![\p{L}\p{N}])`), "iu");
const RED_FLAGS = [
  [rx(String.raw`^(guarante|гарантира|гарантиран)`), "гаранция за резултат"],
  [rx(String.raw`^(cure|cures|лекува|излекува)`), "медицинско твърдение"],
  [rx(String.raw`^(lose \d+ ?(kg|lbs)|отслабн\p{L}* с \d+)`), "конкретна загуба на тегло"],
  [rx(String.raw`^(get rich|забогате|пасивен доход|\$\d+k? (a|per) (day|month))`), "обещание за печалба"],
  [rx(String.raw`^(before\s*(and|&|\/)\s*after|преди и след)`), "преди/след"],
  [rx(String.raw`^(only \d+ left|остана(ха)? (само )?\d+ бр)`), "фалшив недостиг"],
  [rx(String.raw`(\d{1,3},)?\d{3,} (happy|доволни) (customers|клиенти)`), "непроверимо социално доказателство"],
  [rx(String.raw`^(you are|ти си|вие сте) (fat|overweight|дебел|депресиран|болен)`), "лични характеристики"],
  [rx(String.raw`(100|1000)%`), "абсолютно твърдение"],
];
const LIMITS = { meta: { primaryText: 500, headline: 40, description: 30 }, tiktok: { primaryText: 100, headline: 40, description: 0 } };

export function checkCompliance(c, platform = c.platform) {
  const issues = [];
  const text = `${c.hook || ""} ${c.primaryText || c.primary_text || ""} ${c.headline || ""} ${c.description || ""}`;
  for (const [re, label] of RED_FLAGS) if (re.test(text)) issues.push({ level: "block", text: `Рисково за рекламната политика: ${label}` });
  const L = LIMITS[platform] || LIMITS.meta;
  const pt = c.primaryText ?? c.primary_text ?? "";
  if (pt.length > L.primaryText) issues.push({ level: "block", text: `Текстът е ${pt.length} знака (макс. ${L.primaryText} за ${platform})` });
  if (platform === "meta" && pt.length > 125) issues.push({ level: "warn", text: "Над 125 знака се скрива зад „Виж още“" });
  if ((c.headline || "").length > L.headline) issues.push({ level: "warn", text: `Заглавието е над ${L.headline} знака` });
  if (!pt.trim()) issues.push({ level: "block", text: "Липсва основен текст" });
  return { ok: !issues.some((i) => i.level === "block"), issues };
}

const parseC = (r) => r && { ...r, compliance: r.compliance ? JSON.parse(r.compliance) : null };
export const listCreatives = (productId = null) => (productId ? db.prepare("SELECT * FROM creatives WHERE product_id = ? ORDER BY created_at DESC").all(productId) : db.prepare("SELECT * FROM creatives ORDER BY created_at DESC LIMIT 300").all()).map(parseC);
export const getCreative = (id) => parseC(db.prepare("SELECT * FROM creatives WHERE id = ?").get(id));

export function saveCreative({ productId = null, platform = "meta", label, angle = "", hook = "", primaryText, headline = "", description = "", cta = "SHOP_NOW", image = null, videoScript = "", source = "ти" }) {
  if (!["meta", "tiktok"].includes(platform)) throw new Error("Непозната платформа.");
  const c = { platform, hook, primaryText: String(primaryText || "").slice(0, 2000), headline: String(headline).slice(0, 120), description: String(description).slice(0, 120) };
  const compliance = checkCompliance(c, platform);
  if (image && !/^https:\/\//.test(image) && !/^asset:[A-Za-z0-9_-]{6,20}$/.test(image)) throw new Error("Изображението трябва да е https:// адрес или снимка от Creative Studio.");
  const id = uid(10);
  db.prepare("INSERT INTO creatives (id, product_id, platform, label, angle, hook, primary_text, headline, description, cta, image, video_script, source, compliance, status, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
    id, productId, platform, String(label || angle || "вариант").slice(0, 60), String(angle).slice(0, 120), String(hook).slice(0, 300), c.primaryText, c.headline, c.description, String(cta).slice(0, 30), image, String(videoScript).slice(0, 3000), source, JSON.stringify(compliance), compliance.ok ? "ready" : "blocked", Date.now(),
  );
  return getCreative(id);
}
/** Attach (or remove) a Creative Studio image to an ad variant. Only image assets. */
export function setCreativeImage(id, assetId) {
  const c = getCreative(id);
  if (!c) throw new Error("Няма такъв рекламен вариант.");
  if (assetId) {
    const a = db.prepare("SELECT kind FROM creative_assets WHERE id = ?").get(assetId);
    if (a?.kind !== "image") throw new Error("Избери снимка от Creative Studio.");
  }
  db.prepare("UPDATE creatives SET image = ? WHERE id = ?").run(assetId ? `asset:${assetId}` : null, id);
  return getCreative(id);
}

export function deleteCreative(id) {
  db.prepare("DELETE FROM creatives WHERE id = ?").run(id);
}

// ── A/B experiments ──

const parseE = (r) => r && { ...r, variants: JSON.parse(r.variants), result: r.result ? JSON.parse(r.result) : null };
export const listExperiments = () => db.prepare("SELECT * FROM experiments ORDER BY created_at DESC LIMIT 100").all().map(parseE);
export const getExperiment = (id) => parseE(db.prepare("SELECT * FROM experiments WHERE id = ?").get(id));

/** variants: [{ label, adId, creativeId? }] — ads that compete inside the same ad set. metric: ctr | cvr (purchases / click). */
export function createExperiment({ name, platform, productId = null, campaignId = null, adsetId = null, variants, metric = "ctr" }) {
  if (!Array.isArray(variants) || variants.length < 2) throw new Error("A/B тест иска поне 2 варианта.");
  if (!["ctr", "cvr"].includes(metric)) throw new Error("Метрика: ctr или cvr.");
  const id = uid(10);
  const now = Date.now();
  db.prepare("INSERT INTO experiments (id, name, platform, product_id, campaign_id, adset_id, variants, metric, status, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?, 'running', ?,?)").run(id, String(name).slice(0, 100), platform, productId, campaignId, adsetId, JSON.stringify(variants), metric, now, now);
  return getExperiment(id);
}
export function setExperiment(id, patch) {
  const e = getExperiment(id);
  if (!e) throw new Error("Няма такъв тест.");
  db.prepare("UPDATE experiments SET status = ?, result = ?, campaign_id = COALESCE(?, campaign_id), adset_id = COALESCE(?, adset_id), variants = ?, updated_at = ? WHERE id = ?").run(patch.status ?? e.status, JSON.stringify(patch.result ?? e.result), patch.campaignId ?? null, patch.adsetId ?? null, JSON.stringify(patch.variants ?? e.variants), Date.now(), id);
  return getExperiment(id);
}

/** Standard normal CDF (Abramowitz–Stegun). */
function phi(z) {
  const t = 1 / (1 + 0.2316419 * Math.abs(z));
  const d = 0.3989423 * Math.exp((-z * z) / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return z > 0 ? 1 - p : p;
}

/** Two-proportion z-test: is a's rate higher than b's? Returns { z, p (two-sided) }. */
export function zTest(succA, nA, succB, nB) {
  if (!nA || !nB) return { z: 0, p: 1 };
  const pA = succA / nA, pB = succB / nB, pool = (succA + succB) / (nA + nB);
  const se = Math.sqrt(pool * (1 - pool) * (1 / nA + 1 / nB));
  if (!se) return { z: 0, p: 1 };
  const z = (pA - pB) / se;
  return { z: +z.toFixed(3), p: +(2 * (1 - phi(Math.abs(z)))).toFixed(4) };
}

/** Current numbers per variant and a decision when the best one is significantly better than every other. */
export function evaluateExperiment(e, { minImpressions = 1000, alpha = 0.05 } = {}) {
  const rows = adsDb.get().daily.filter((d) => d.platform === e.platform && Date.parse(d.date) >= e.created_at - 86400_000);
  const stats = e.variants.map((v) => {
    const r = rows.filter((d) => d.adId === v.adId);
    const impressions = r.reduce((s, x) => s + x.impressions, 0), clicks = r.reduce((s, x) => s + x.clicks, 0), purchases = r.reduce((s, x) => s + x.purchases, 0), spend = r.reduce((s, x) => s + x.spend, 0);
    const [succ, n] = e.metric === "ctr" ? [clicks, impressions] : [purchases, clicks];
    return { ...v, impressions, clicks, purchases, spend: +spend.toFixed(2), rate: n ? +((succ / n) * 100).toFixed(3) : 0, succ, n };
  });
  const enough = stats.every((s) => s.impressions >= minImpressions && (e.metric === "ctr" || s.clicks >= 100));
  const best = [...stats].sort((a, b) => b.succ / (b.n || 1) - a.succ / (a.n || 1))[0];
  const tests = stats.filter((s) => s !== best).map((s) => ({ vs: s.label, ...zTest(best.succ, best.n, s.succ, s.n) }));
  const significant = enough && tests.every((t) => t.p < alpha && t.z > 0);
  return { stats, best: best.label, tests, enough, winner: significant ? best.label : null, decidedAt: significant ? Date.now() : null };
}
