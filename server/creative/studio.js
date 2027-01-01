// NEXORA Creative Studio: an asset library per product (images, videos, voiceovers, scripts, landing pages), a Brand Kit,
// AI image generation (Gemini image models — paid Google plan), video ad scripts, ElevenLabs voiceovers, landing pages,
// and creative performance from the ad accounts. Images and videos can also be BUILT in the browser from the product
// photo, the brand and the script (no external service) and uploaded here.
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { db, uid, kvGet, kvSet, execLog } from "../core/db.js";
import { DATA_DIR } from "../config.js";
import { log } from "../bus.js";
import { safeFetch } from "../core/netguard.js";
import { listProducts } from "../commerce/products.js";

const DIR = () => path.join(DATA_DIR, "creative");
const LIMIT = { image: 10 * 1048576, video: 60 * 1048576, audio: 15 * 1048576 };

// ── Brand Kit ────────────────────────────────────────────────
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const Brand = z.object({
  name: z.string().max(60),
  tagline: z.string().max(120),
  colors: z.object({ primary: hex, accent: hex, text: hex, background: hex }),
  font: z.enum(["Inter", "Montserrat", "Poppins", "Playfair Display", "Bebas Neue", "Roboto"]),
  tone: z.string().max(200),
  banned: z.array(z.string().max(40)).max(40), // words the brand never uses
  logoAssetId: z.string().nullable(),
});
const BRAND_DEFAULTS = { name: "", tagline: "", colors: { primary: "#0EA5E9", accent: "#F59E0B", text: "#FFFFFF", background: "#0B1220" }, font: "Montserrat", tone: "уверен, приятелски, без преувеличения", banned: [], logoAssetId: null };
export const brandKit = () => ({ ...BRAND_DEFAULTS, ...kvGet("creative.brand", {}) });
export function setBrandKit(patch) {
  const cur = brandKit();
  return kvSet("creative.brand", Brand.parse({ ...cur, ...patch, colors: { ...cur.colors, ...(patch.colors || {}) } }));
}

// ── asset library ────────────────────────────────────────────
const parse = (r) => r && { ...r, content: r.content ? JSON.parse(r.content) : null, meta: r.meta ? JSON.parse(r.meta) : {}, url: r.file ? `/api/creative/assets/${r.id}/file` : null };
export const getAsset = (id) => parse(db.prepare("SELECT * FROM creative_assets WHERE id = ?").get(id));
export function listAssets({ productId = null, kind = null, limit = 200 } = {}) {
  const where = [], args = [];
  if (productId) where.push("product_id = ?"), args.push(productId);
  if (kind) where.push("kind = ?"), args.push(kind);
  return db.prepare(`SELECT * FROM creative_assets ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY created_at DESC LIMIT ?`).all(...args, limit).map(parse);
}

/** The real file type from the first bytes — never trust the name or the browser. */
export function sniff(buf) {
  const b = buf.subarray(0, 16), s = (a, z2) => b.subarray(a, z2).toString("latin1");
  if (b[0] === 0x89 && s(1, 4) === "PNG") return { kind: "image", mime: "image/png", ext: "png" };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { kind: "image", mime: "image/jpeg", ext: "jpg" };
  if (s(0, 4) === "RIFF" && s(8, 12) === "WEBP") return { kind: "image", mime: "image/webp", ext: "webp" };
  if (s(4, 8) === "ftyp") return { kind: "video", mime: "video/mp4", ext: "mp4" };
  if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) return { kind: "video", mime: "video/webm", ext: "webm" };
  if (s(0, 3) === "ID3" || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { kind: "audio", mime: "audio/mpeg", ext: "mp3" };
  return null;
}

export function saveFileAsset({ productId = null, title, source, buffer, meta = {} }) {
  const t = sniff(buffer);
  if (!t) throw new Error("Неподдържан файл — само PNG, JPEG, WebP, MP4, WebM или MP3.");
  if (buffer.length > LIMIT[t.kind]) throw new Error(`Файлът е твърде голям (макс. ${LIMIT[t.kind] / 1048576} MB за ${t.kind}).`);
  if (productId && !listProducts().some((p) => p.id === productId)) throw new Error("Няма такъв продукт.");
  const id = uid(12);
  fs.mkdirSync(DIR(), { recursive: true });
  const file = `${id}.${t.ext}`;
  fs.writeFileSync(path.join(DIR(), file), buffer);
  db.prepare("INSERT INTO creative_assets (id, product_id, kind, title, source, mime, file, size, content, meta, created_at) VALUES (?,?,?,?,?,?,?,?,NULL,?,?)").run(id, productId, t.kind, String(title || t.kind).slice(0, 120), source, t.mime, file, buffer.length, JSON.stringify(meta), Date.now());
  execLog("marketing", "creative.asset", "done", `Creative Studio: ${t.kind} „${title}“ (${source})`, id);
  return getAsset(id);
}

export function saveContentAsset({ productId = null, kind, title, source, content, meta = {} }) {
  if (!["script", "landing"].includes(kind)) throw new Error("Непознат вид съдържание.");
  const id = uid(12);
  db.prepare("INSERT INTO creative_assets (id, product_id, kind, title, source, mime, file, size, content, meta, created_at) VALUES (?,?,?,?,?,NULL,NULL,NULL,?,?,?)").run(id, productId, kind, String(title).slice(0, 120), source, JSON.stringify(content), JSON.stringify(meta), Date.now());
  return getAsset(id);
}

export function assetPath(a) {
  const p = path.join(DIR(), path.basename(a.file || ""));
  if (!a.file || !fs.existsSync(p)) throw new Error("Файлът липсва.");
  return p;
}

export function deleteAsset(id) {
  const a = getAsset(id);
  if (!a) throw new Error("Няма такъв материал.");
  const used = db.prepare("SELECT label FROM creatives WHERE image = ?").get(`asset:${id}`);
  if (used) throw new Error(`Материалът се ползва в рекламния вариант „${used.label}“.`);
  if (a.file) fs.rmSync(path.join(DIR(), path.basename(a.file)), { force: true });
  db.prepare("DELETE FROM creative_assets WHERE id = ?").run(id);
  return { ok: true };
}

// ── product photo (for the builders and as the AI reference) ──
/** The supplier's product photo through NEXORA (public https only, SSRF-checked, image types only). */
export async function productPhoto(productId) {
  const p = listProducts().find((x) => x.id === productId);
  const url = p?.supplier?.image;
  if (!url) return null;
  const res = await safeFetch(url, { signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`снимката на доставчика не се зареди (HTTP ${res.status})`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > LIMIT.image) throw new Error("снимката на доставчика е твърде голяма");
  const t = sniff(buf);
  if (t?.kind !== "image") throw new Error("адресът на доставчика не е снимка");
  return { buffer: buf, mime: t.mime };
}

// ── AI images ────────────────────────────────────────────────
export const IMAGE_TEMPLATES = {
  studio: { label: "Студийна снимка", prompt: "a clean studio product photo on a seamless background in the brand colour, soft shadows, centred, high-end e-commerce style" },
  lifestyle: { label: "В употреба (lifestyle)", prompt: "a realistic lifestyle scene where the product is used in a natural home setting, warm light, shallow depth of field" },
  flatlay: { label: "Flat lay", prompt: "a top-down flat lay composition with a few tasteful props that match the product category, brand colours" },
  background: { label: "Нов фон", prompt: "the same product photo with the background replaced by an elegant, minimal scene in the brand colours" },
  gift: { label: "Подарък", prompt: "the product presented as a gift: wrapping paper, ribbon, festive but minimal, brand colours" },
};
/**
 * One AI image for a product. The product photo is passed as the reference so the product itself stays faithful.
 * gen: injected generator ({ prompt, ref, aspect }) → { mime, data, model }.
 */
export async function generateImage({ productId, template = "studio", extra = "", aspect = "1:1" }, gen) {
  const p = listProducts().find((x) => x.id === productId);
  if (!p) throw new Error("Избери продукт.");
  const t = IMAGE_TEMPLATES[template] || IMAGE_TEMPLATES.studio;
  const b = brandKit();
  let ref = null;
  try {
    const ph = await productPhoto(productId);
    if (ph) ref = { mime: ph.mime, data: ph.buffer.toString("base64") };
  } catch (err) {
    log("warn", "ads", `Creative Studio: ${err.message} — генерирам без референтна снимка`);
  }
  const prompt = [
    `Create ${t.prompt}.`,
    `Product: ${p.name}${p.category ? ` (${p.category})` : ""}.`,
    ref ? "Use the attached photo as the exact product: keep its shape, colours, proportions and details unchanged; do not invent features." : "",
    `Brand colours: primary ${b.colors.primary}, accent ${b.colors.accent}, background ${b.colors.background}.`,
    "No text, no logos, no watermarks, no people's faces that could be mistaken for real customers, no claims.",
    extra ? `Extra direction: ${String(extra).slice(0, 300)}` : "",
  ].filter(Boolean).join(" ");
  const img = await gen({ prompt, ref, aspect });
  return saveFileAsset({ productId, title: `${t.label} · ${p.name}`.slice(0, 120), source: `AI · ${img.model}`, buffer: img.data, meta: { template, aspect, prompt, ai: true, reference: Boolean(ref) } });
}

// ── scripts, voiceovers, landing pages ───────────────────────
export async function createScript({ productId, template = "pas", durationSec = 20, platform = "tiktok" }, aiScript, compliance) {
  const p = listProducts().find((x) => x.id === productId);
  if (!p) throw new Error("Избери продукт.");
  const s = await aiScript(p, { template, durationSec: Math.max(8, Math.min(60, Number(durationSec) || 20)), platform, brand: brandKit() });
  const words = s.scenes.map((x) => `${x.onScreenText} ${x.voiceover}`).join(" ");
  // only the ad-policy red flags apply to a spoken script — the ad-text length limits do not
  const raw = compliance({ platform: "meta", hook: s.hook, primaryText: `${words} ${s.caption}`, headline: "", description: s.cta });
  const issues = raw.issues.filter((i) => /рекламната политика/.test(i.text));
  const check = { ok: !issues.some((i) => i.level === "block"), issues };
  const banned = brandKit().banned.filter((w) => w && new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i").test(words));
  return saveContentAsset({ productId, kind: "script", title: `Сценарий · ${s.title}`, source: "AI", content: s, meta: { template, durationSec, platform, compliance: check, banned } });
}

/** Voiceover of a script (or any text) through ElevenLabs, in ≤ 600-character chunks joined into one MP3. */
export async function createVoiceover({ productId = null, scriptId = null, text = "" }, tts) {
  let body = String(text || "").trim(), title = "Глас";
  if (scriptId) {
    const s = getAsset(scriptId);
    if (s?.kind !== "script") throw new Error("Няма такъв сценарий.");
    body = s.content.scenes.map((x) => x.voiceover).join(" ");
    productId ||= s.product_id;
    title = `Глас · ${s.content.title}`;
  }
  if (!body) throw new Error("Няма текст за озвучаване.");
  if (body.length > 2400) throw new Error("Текстът е твърде дълъг за реклама (макс. 2400 знака).");
  const chunks = [];
  let cur = "";
  for (const sentence of body.split(/(?<=[.!?…])\s+/)) {
    if ((cur + " " + sentence).trim().length > 580 && cur) chunks.push(cur.trim()), (cur = "");
    cur += " " + sentence;
  }
  if (cur.trim()) chunks.push(cur.trim());
  const parts = [];
  for (const c of chunks) parts.push((await tts(c)).audio);
  return saveFileAsset({ productId, title: title.slice(0, 120), source: "ElevenLabs", buffer: Buffer.concat(parts), meta: { chars: body.length, scriptId } });
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
/** Landing page HTML for a Shopify product description (only safe tags, inline brand styles, no scripts). */
export function renderLanding(d, b = brandKit(), { image = null } = {}) {
  const c = b.colors;
  return `<div style="font-family:${esc(b.font)},Arial,sans-serif;line-height:1.55;color:#1f2937">
<h2 style="font-size:28px;margin:0 0 8px;color:${c.background}">${esc(d.headline)}</h2>
<p style="font-size:17px;margin:0 0 18px;color:#4b5563">${esc(d.subheadline)}</p>
${image ? `<p><img src="${esc(image)}" alt="${esc(d.headline)}" style="max-width:100%;border-radius:12px"></p>` : ""}
<h3 style="color:${c.primary}">Защо ще го харесаш</h3>
<ul>${d.benefits.map((x) => `<li><strong>${esc(x.title)}</strong> — ${esc(x.text)}</li>`).join("")}</ul>
${d.howItWorks.length ? `<h3 style="color:${c.primary}">Как работи</h3><ol>${d.howItWorks.map((x) => `<li>${esc(x)}</li>`).join("")}</ol>` : ""}
${d.specs.length ? `<h3 style="color:${c.primary}">Характеристики</h3><table style="border-collapse:collapse">${d.specs.map((x) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7280">${esc(x.label)}</td><td style="padding:4px 0"><strong>${esc(x.value)}</strong></td></tr>`).join("")}</table>` : ""}
${d.faq.length ? `<h3 style="color:${c.primary}">Въпроси</h3>${d.faq.map((x) => `<p><strong>${esc(x.q)}</strong><br>${esc(x.a)}</p>`).join("")}` : ""}
<p style="margin-top:18px"><span style="display:inline-block;background:${c.accent};color:#111;padding:10px 18px;border-radius:999px;font-weight:700">${esc(d.cta)}</span></p>
</div>`;
}

export async function createLanding({ productId, policy = "" }, aiLanding) {
  const p = listProducts().find((x) => x.id === productId);
  if (!p) throw new Error("Избери продукт.");
  const d = await aiLanding(p, { brand: brandKit(), policy: String(policy).slice(0, 1500) });
  const html = renderLanding(d, brandKit(), { image: /^https:\/\//.test(p.supplier?.image || "") ? p.supplier.image : null });
  return saveContentAsset({ productId, kind: "landing", title: `Страница · ${d.headline}`, source: "AI", content: { data: d, html } });
}

// ── creative performance ─────────────────────────────────────
/** Per ad creative (and the asset it uses): spend, CTR, CPC, purchases, ROAS from the synced ad accounts. */
export function creativePerformance({ perf, experiments, creatives }) {
  const byAd = new Map(perf.map((a) => [a.id, a]));
  const rows = [];
  for (const c of creatives) {
    const adIds = experiments.flatMap((e) => e.variants.filter((v) => v.creativeId === c.id).map((v) => v.adId));
    const ads = adIds.map((id) => byAd.get(id)).filter(Boolean);
    const sum = (k) => ads.reduce((a, x) => a + (x[k] || 0), 0);
    const spend = +sum("spend").toFixed(2), impressions = sum("impressions"), clicks = sum("clicks"), purchases = sum("purchases"), revenue = +sum("revenue").toFixed(2);
    rows.push({
      creativeId: c.id, label: c.label, productId: c.product_id, platform: c.platform, angle: c.angle, assetId: String(c.image || "").startsWith("asset:") ? c.image.slice(6) : null,
      ads: ads.length, spend, impressions, clicks, purchases, revenue,
      ctr: impressions ? +((clicks / impressions) * 100).toFixed(2) : null, cpc: clicks ? +(spend / clicks).toFixed(2) : null, cpa: purchases ? +(spend / purchases).toFixed(2) : null, roas: spend ? +(revenue / spend).toFixed(2) : null,
    });
  }
  return rows.sort((a, b) => b.spend - a.spend);
}
