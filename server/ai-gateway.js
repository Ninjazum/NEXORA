// AI Gateway: which provider may answer, in what order, within which quotas — decided deterministically here.
//   providers: anthropic (Claude, paid) · gemini (free tier or paid) · ollama (local, free)
//   modes: auto (Claude → Gemini → Ollama) · gemini-first · gemini-only · claude-only · ollama-only
//   allowPaid: false = a paid provider is NEVER called — free-tier exhaustion pauses/reschedules work instead.
//   It is OFF unless you turn it on (AI Gateway screen or NEXORA_AI_ALLOW_PAID=true). Note: geminiTier "free" is
//   NEXORA's assumption about your Google project, not a guarantee from Google that the key is never billed.
// Privacy modes (what may leave this computer — on top of the provider order):
//   strict-offline: ONLY a local model (Ollama on this machine) and no internet tools — nothing leaves the computer
//   free-only:      free providers only (local, Gemini free tier) — a paid provider is never called, whatever else says
//   hybrid:         free first; a paid provider only as a fallback, and only when allowPaid is on and money is left
//   paid:           the provider order as set; paid providers allowed (still only with allowPaid and money left)
// The privacy mode can only make things STRICTER than allowPaid: no mode turns paid usage on by itself.
// Pin: "use this model" — that provider (and model) is tried first; if it cannot answer, the receipt says who did.
// Money (the "AI" budget in Autopilot) applies only to paid providers; free-tier requests are limited by the
// provider's quota (RPM / TPM / RPD), tracked here and learned from the provider's own 429 answers.
import crypto from "node:crypto";
import { z } from "zod";
import { kvGet, kvSet } from "./core/db.js";
import { bus, log } from "./bus.js";
import { budgetLeft } from "./core/policy.js";
import { setOfflineCheck } from "./core/net.js";

const MODES = ["auto", "gemini-first", "gemini-only", "claude-only", "ollama-only"];
export const PRIVACY = ["strict-offline", "free-only", "hybrid", "paid"];
export const PROVIDERS = ["anthropic", "gemini", "ollama"];
const Settings = z.object({
  mode: z.enum(MODES),
  allowPaid: z.boolean(), // may a PAID provider be used at all (Claude, or Gemini on a paid tier)
  geminiTier: z.enum(["free", "paid"]),
  geminiModels: z.array(z.string().regex(/^[a-z0-9.\-]{3,60}$/)).max(8), // empty = discovered automatically
  quota: z.object({ rpm: z.number().int().min(1).max(10000), rpd: z.number().int().min(1).max(1000000), tpm: z.number().int().min(1000).max(100000000) }), // per Gemini model, free tier
  concurrency: z.number().int().min(1).max(10),
  ollamaUrl: z.string().max(200),
  ollamaModel: z.string().max(80),
  ollamaVisionModel: z.string().max(80), // a local model that sees images (Screen Vision offline), e.g. qwen2.5vl:7b
  cacheMin: z.number().int().min(0).max(1440), // 0 = no cache for one-shot requests
  privacy: z.enum(PRIVACY),
  pin: z.object({ provider: z.enum(PROVIDERS), model: z.string().regex(/^[A-Za-z0-9._:/-]{0,80}$/) }).nullable(),
});
const envPrivacy = () => (PRIVACY.includes(process.env.NEXORA_PRIVACY_MODE) ? process.env.NEXORA_PRIVACY_MODE : null);
const envMode = () => {
  const m = String(process.env.NEXORA_AI_PROVIDER || "").toLowerCase();
  return { gemini: "gemini-first", anthropic: "claude-only", claude: "claude-only", ollama: "ollama-only" }[m] || (MODES.includes(m) ? m : "auto");
};
const DEFAULTS = () => ({ mode: envMode(), allowPaid: process.env.NEXORA_AI_ALLOW_PAID === "true", geminiTier: process.env.NEXORA_GEMINI_TIER === "paid" ? "paid" : "free", geminiModels: String(process.env.NEXORA_GEMINI_MODELS || "").split(",").map((s) => s.trim()).filter(Boolean), quota: { rpm: Number(process.env.NEXORA_GEMINI_RPM) || 10, rpd: Number(process.env.NEXORA_GEMINI_RPD) || 250, tpm: Number(process.env.NEXORA_GEMINI_TPM) || 250000 }, concurrency: 2, ollamaUrl: process.env.NEXORA_OLLAMA_URL || "http://127.0.0.1:11434", ollamaModel: process.env.NEXORA_OLLAMA_MODEL || "", ollamaVisionModel: process.env.NEXORA_OLLAMA_VISION_MODEL || "", cacheMin: 15, privacy: envPrivacy(), pin: null });
export const gatewaySettings = () => {
  const s = { ...DEFAULTS(), ...kvGet("ai.gateway", {}) };
  // no privacy mode chosen yet (settings from before the upgrade): follow the paid switch, so nothing changes by
  // itself — paid allowed → "paid" (the provider order exactly as before), otherwise "free-only"
  if (!PRIVACY.includes(s.privacy)) s.privacy = s.allowPaid ? "paid" : "free-only";
  return s;
};
export function setGatewaySettings(patch) {
  const cur = gatewaySettings();
  const next = Settings.parse({ ...cur, ...patch, quota: { ...cur.quota, ...(patch.quota || {}) }, pin: patch.pin === undefined ? cur.pin : patch.pin });
  kvSet("ai.gateway", next);
  bus.emit("ai.gateway");
  return next;
}

// ── provider availability (keys are checked by the providers; here: policy) ──
const configured = { anthropic: () => false, gemini: () => false, ollama: () => Boolean(ollamaModelName()) };
/** The local model to use: the pinned one, else the configured one. */
export function ollamaModelName() {
  const s = gatewaySettings();
  return s.pin?.provider === "ollama" && s.pin.model ? s.pin.model : s.ollamaModel;
}
/** Is this address on this computer (so a call to it never leaves the machine)? */
import { isLocalUrl, selectProviders } from "../packages/ai-gateway/index.js";
export { isLocalUrl };
export const privacyMode = () => gatewaySettings().privacy;
// the network monitor blocks every non-local connection of the whole process in strict-offline (not only the AI)
setOfflineCheck(() => {
  try {
    return gatewaySettings().privacy === "strict-offline";
  } catch {
    return false;
  }
});
/** May anything (AI or a tool) reach the internet in the current privacy mode? */
export const networkAllowed = () => privacyMode() !== "strict-offline";
export const setConfigured = (p, fn) => (configured[p] = fn);
export const isPaid = (p) => p === "anthropic" || (p === "gemini" && gatewaySettings().geminiTier === "paid");

/** Providers to try, in order, for this call — paid ones only when allowed and money is left. */
export function providerOrder({ pii = false } = {}) {
  return selectProviders(gatewaySettings(), {pii, configured, down, budgetLeft, allowPII: process.env.NEXORA_GEMINI_ALLOW_PII === "true"});
}
/** Can AI work right now? Money matters only for paid providers; free ones need quota. */
export function aiAvailable(opts = {}) {
  return providerOrder(opts).some((p) => p !== "gemini" || geminiModelsReady().length > 0);
}
export function whyNoAi() {
  const s = gatewaySettings();
  if (s.privacy === "strict-offline") return configured.ollama() ? (isLocalUrl(s.ollamaUrl) ? "локалният модел (Ollama) не е наличен" : "режим „строго офлайн“: адресът на Ollama не е на този компютър") : "режим „строго офлайн“ изисква локален модел (Ollama) — няма зададен";
  if (!configured.anthropic() && !configured.gemini() && !configured.ollama()) return "няма AI ключ (ANTHROPIC_API_KEY / GEMINI_API_KEY) или локален модел";
  if (configured.gemini() && !geminiModelsReady().length && ["gemini-only", "gemini-first", "auto"].includes(s.mode)) return `квотата на Gemini е изчерпана${quotaResetAt() ? ` до ${new Date(quotaResetAt()).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit" })}` : ""}`;
  if (!s.allowPaid && s.mode === "claude-only") return "Claude е платен, а платените доставчици са забранени (AI Gateway)";
  if (s.allowPaid && budgetLeft("ai_usd") <= 0.05 && configured.anthropic()) return "паричният AI бюджет е изчерпан (важи само за платени доставчици)";
  return "няма наличен AI доставчик";
}

// ── outages (a provider that failed for a reason that will not fix itself in seconds) ──
const down = {};
const downWhy = {};
export function markDown(p, ms, why) {
  down[p] = Date.now() + ms;
  downWhy[p] = why;
  log("warn", "ai", `${p}: ${why} — пауза ${Math.round(ms / 60000)} мин.`);
  bus.emit("ai.gateway");
}
export const providerDown = (p) => (down[p] > Date.now() ? { until: down[p], why: downWhy[p] } : null);

// ── Gemini: model discovery, per-model quota (RPM / TPM / RPD), cooldowns learned from 429 ──
let discovered = { at: 0, models: [] };
export const setDiscovered = (models) => (discovered = { at: Date.now(), models });
export const discoveredModels = () => discovered;
const SKIP = /image|tts|audio|live|embed|omni|robotics|computer|transcribe|aqa|gemma|veo|imagen|lyria|research|antigravity|-exp/i;
/** The model chain: your list, or the discovered text models (stable aliases first, newest flash, then lite). */
export function geminiChain() {
  const s = gatewaySettings();
  const pinned = s.pin?.provider === "gemini" && s.pin.model ? s.pin.model : null;
  if (pinned) return [pinned, ...baseChain(s).filter((m) => m !== pinned)];
  return baseChain(s);
}
function baseChain(s) {
  if (s.geminiModels.length) return s.geminiModels;
  const names = discovered.models.filter((m) => !SKIP.test(m));
  if (!names.length) return ["gemini-flash-latest", "gemini-flash-lite-latest"]; // stable aliases until discovery ran
  const ver = (n) => Number(n.match(/gemini-(\d+(?:\.\d+)?)/)?.[1] || 0);
  const rank = (n) => (n === "gemini-flash-latest" ? 0 : n === "gemini-flash-lite-latest" ? 1 : /lite/.test(n) ? 3 : /flash/.test(n) ? 2 : 9);
  return names.filter((n) => rank(n) < 9 && !/preview/.test(n)).sort((a, b) => rank(a) - rank(b) || ver(b) - ver(a)).slice(0, 4);
}
const usage = kvGet("ai.gateway.usage", { day: null, models: {} }); // per model: { rpd, tokens, errors429 }
const minute = new Map(); // model → [{ t, tokens }]
const cool = new Map(); // model → { until, why }
const today = () => new Date().toLocaleDateString("sv-SE", { timeZone: "America/Los_Angeles" }); // Google resets daily quota at midnight Pacific
function dayRoll() {
  if (usage.day !== today()) {
    usage.day = today();
    usage.models = {};
    kvSet("ai.gateway.usage", usage);
  }
}
function nextPacificMidnight() {
  const now = new Date();
  const pt = new Date(now.toLocaleString("en-US", { timeZone: "America/Los_Angeles" }));
  const ms = (24 * 3600 - (pt.getHours() * 3600 + pt.getMinutes() * 60 + pt.getSeconds())) * 1000;
  return Date.now() + ms + 60e3;
}
/** Is this model inside its local quota and not cooling down? */
export function geminiModelReady(model, estTokens = 2000) {
  dayRoll();
  const s = gatewaySettings();
  const c = cool.get(model);
  if (c?.until > Date.now()) return false;
  if (s.geminiTier === "paid") return true;
  const m = usage.models[model] || { rpd: 0 };
  if (m.rpd >= s.quota.rpd) return false;
  const w = (minute.get(model) || []).filter((x) => Date.now() - x.t < 60e3);
  if (w.length >= s.quota.rpm) return false;
  if (w.reduce((a, x) => a + x.tokens, 0) + estTokens > s.quota.tpm) return false;
  return true;
}
export const geminiModelsReady = (est) => geminiChain().filter((m) => geminiModelReady(m, est));
export function quotaResetAt() {
  const t = geminiChain().map((m) => cool.get(m)?.until || 0).filter((x) => x > Date.now());
  return t.length ? Math.min(...t) : null;
}
export function noteGeminiRequest(model, tokens) {
  dayRoll();
  const m = (usage.models[model] ||= { rpd: 0, tokens: 0, errors429: 0 });
  m.rpd++;
  m.tokens += tokens;
  minute.set(model, [...(minute.get(model) || []).filter((x) => Date.now() - x.t < 60e3), { t: Date.now(), tokens }]);
  kvSet("ai.gateway.usage", usage);
}
/** A model refused: learn how long from the provider's own answer (RetryInfo, per-day quota) when it says so. */
export function noteGeminiRefusal(model, status, err = {}) {
  dayRoll();
  let until = Date.now() + (status === 404 ? 24 * 3600e3 : status === 503 || status === 0 ? 2 * 60e3 : 60e3);
  let why = status === 404 ? "моделът не е достъпен" : status === 503 ? "претоварен" : status === 0 ? "не отговори" : "отказ";
  if (status === 429) {
    (usage.models[model] ||= { rpd: 0, tokens: 0, errors429: 0 }).errors429++;
    kvSet("ai.gateway.usage", usage);
    const details = Array.isArray(err.details) ? err.details : [];
    const retry = details.find((d) => /RetryInfo/.test(d["@type"] || ""))?.retryDelay;
    const perDay = details.some((d) => (d.violations || []).some((v) => /PerDay/i.test(v.quotaId || ""))) || /per day|daily/i.test(err.message || "");
    if (perDay) {
      until = nextPacificMidnight();
      why = "дневната безплатна квота е изчерпана";
    } else {
      const sec = Number(String(retry || "").replace(/s$/, "")) || 60;
      until = Date.now() + Math.min(3600, sec + 2) * 1000;
      why = "лимит на заявки (квота)";
    }
  }
  cool.set(model, { until, why });
  bus.emit("ai.gateway");
}
export const geminiCooldowns = () => Object.fromEntries([...cool.entries()].filter(([, c]) => c.until > Date.now()));

// ── concurrency ──
const active = { anthropic: 0, gemini: 0, ollama: 0 };
const waiters = { anthropic: [], gemini: [], ollama: [] };
export async function withSlot(p, fn) {
  const lim = p === "anthropic" ? 4 : gatewaySettings().concurrency;
  if (active[p] >= lim) await new Promise((r) => waiters[p].push(r));
  active[p]++;
  try {
    return await fn();
  } finally {
    active[p]--;
    waiters[p].shift()?.();
  }
}

// ── cache for one-shot requests (identical prompt → same answer for a while) ──
const cache = new Map();
export function cached(kind, key, fn) {
  const ttl = gatewaySettings().cacheMin * 60e3;
  if (!ttl) return fn();
  const h = crypto.createHash("sha256").update(`${kind}\u0000${key}`).digest("hex");
  const hit = cache.get(h);
  if (hit && Date.now() - hit.at < ttl) {
    stats.cacheHits++;
    return Promise.resolve(structuredClone(hit.value));
  }
  return fn().then((value) => {
    cache.set(h, { at: Date.now(), value: structuredClone(value) });
    if (cache.size > 300) cache.delete(cache.keys().next().value);
    return value;
  });
}
export const stats = { cacheHits: 0, byProvider: { anthropic: 0, gemini: 0, ollama: 0 }, quotaWaits: 0 };

export class QuotaError extends Error {
  constructor(message, retryAt = null) {
    super(message);
    this.quota = true;
    this.retryAt = retryAt;
  }
}

export function gatewayStatus() {
  dayRoll();
  const s = gatewaySettings();
  return {
    settings: s,
    order: providerOrder(),
    available: aiAvailable(),
    why: aiAvailable() ? null : whyNoAi(),
    providers: Object.fromEntries(["anthropic", "gemini", "ollama"].map((p) => [p, { configured: configured[p](), paid: isPaid(p), down: providerDown(p), requests: stats.byProvider[p], local: p === "ollama" && isLocalUrl(s.ollamaUrl) }])),
    privacy: s.privacy,
    pin: s.pin,
    networkAllowed: networkAllowed(),
    gemini: { chain: geminiChain(), discoveredAt: discovered.at || null, discovered: discovered.models.length, models: geminiChain().map((m) => ({ model: m, ready: geminiModelReady(m), today: usage.models[m] || { rpd: 0, tokens: 0, errors429: 0 }, cooldown: cool.get(m)?.until > Date.now() ? cool.get(m) : null })) },
    cacheHits: stats.cacheHits,
    quotaResetAt: quotaResetAt(),
  };
}
