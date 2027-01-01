// Nexora voice: ElevenLabs text-to-speech through NEXORA (the API key never reaches the browser).
//  • models and voices are read from ElevenLabs — the default model is one that lists Bulgarian
//  • every sentence is cached on disk (same text + voice + settings = no second charge)
//  • a monthly character cap in NEXORA on top of your ElevenLabs plan
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { secureJsonFile } from "./jsonfile.js";
import { kvGet, kvSet } from "./core/db.js";
import { DATA_DIR } from "./config.js";
import { log } from "./bus.js";
import { audit } from "./audit.js";
import express from "express";
import { networkAllowed } from "./ai-gateway.js";
import { localStatus, lightStatus, setStudioSettings, studioSettings, transcribe, piperSpeak, MAX_WAV } from "./voice/local.js";

const BASE = () => process.env.NEXORA_ELEVENLABS_MOCK || "https://api.elevenlabs.io";
const secrets = secureJsonFile("voice-secrets.json", { elevenlabs: null });
const CACHE_DIR = path.join(DATA_DIR, "tts-cache");
const CACHE_MAX = 60 * 1048576; // 60 MB of cached audio

const Settings = z.object({
  enabled: z.boolean(),
  voiceId: z.string().max(64).nullable(),
  voiceName: z.string().max(80).nullable(),
  modelId: z.string().max(64).nullable(),
  stability: z.number().min(0).max(1),
  similarity: z.number().min(0).max(1),
  style: z.number().min(0).max(1),
  speed: z.number().min(0.7).max(1.2),
  speakerBoost: z.boolean(),
  maxCharsPerReply: z.number().int().min(50).max(5000),
  monthlyCharCap: z.number().int().min(0).max(10_000_000),
});
const DEFAULTS = { enabled: true, voiceId: null, voiceName: null, modelId: null, stability: 0.45, similarity: 0.8, style: 0.15, speed: 1.0, speakerBoost: true, maxCharsPerReply: 700, monthlyCharCap: 30000 };

export const voiceSettings = () => ({ ...DEFAULTS, ...kvGet("voice.settings", {}) });
export function setVoiceSettings(patch) {
  return kvSet("voice.settings", Settings.parse({ ...voiceSettings(), ...patch }));
}

const month = () => new Date().toLocaleDateString("sv-SE").slice(0, 7);
export function usage() {
  const u = kvGet("voice.usage", { month: month(), chars: 0, cached: 0 });
  return u.month === month() ? u : { month: month(), chars: 0, cached: 0 };
}
function addUsage(chars, cached) {
  const u = usage();
  kvSet("voice.usage", { ...u, chars: u.chars + (cached ? 0 : chars), cached: u.cached + (cached ? chars : 0) });
}

async function el(pathname, { method = "GET", body = null, key = secrets.get().elevenlabs?.apiKey, accept = "application/json" } = {}) {
  if (!key) throw Object.assign(new Error("ElevenLabs не е свързан."), { status: 400 });
  const res = await fetch(`${BASE()}${pathname}`, {
    method,
    headers: { "xi-api-key": key, accept, ...(body ? { "content-type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) {
    const d = await res.json().catch(() => ({}));
    const msg = d?.detail?.message || d?.detail?.status || (typeof d?.detail === "string" ? d.detail : "") || d?.message || `HTTP ${res.status}`;
    throw Object.assign(new Error(`ElevenLabs: ${msg}`), { status: res.status === 401 ? 400 : res.status === 429 ? 429 : 502 });
  }
  return accept === "application/json" ? res.json() : Buffer.from(await res.arrayBuffer());
}

/** Models that can speak, best Nexora-quality first; those listing Bulgarian are marked. */
async function loadModels(key) {
  const list = await el("/v1/models", { key });
  if (!Array.isArray(list)) throw new Error("ElevenLabs върна неочакван отговор за моделите.");
  const rank = (id) => (/v4/.test(id) ? 0 : /v3/.test(id) ? 1 : /multilingual_v2/.test(id) ? 2 : /flash_v2_5/.test(id) ? 3 : /turbo_v2_5/.test(id) ? 4 : 9);
  return list
    .filter((m) => m.can_do_text_to_speech !== false)
    .map((m) => ({ id: m.model_id, name: m.name, bulgarian: (m.languages || []).some((l) => /^bg/i.test(l.language_id || "") || /bulgar/i.test(l.name || "")), languages: (m.languages || []).length, maxChars: m.max_characters_request_free_user ?? null }))
    .sort((a, b) => Number(b.bulgarian) - Number(a.bulgarian) || rank(a.id) - rank(b.id));
}

export async function connectElevenLabs(apiKey) {
  apiKey = String(apiKey || "").trim();
  if (apiKey.length < 20) throw Object.assign(new Error("Невалиден API ключ."), { status: 400 });
  const sub = await el("/v1/user/subscription", { key: apiKey });
  const models = await loadModels(apiKey);
  secrets.get().elevenlabs = { apiKey, connectedAt: Date.now() };
  secrets.save();
  const s = voiceSettings();
  if (!s.modelId || !models.some((m) => m.id === s.modelId)) setVoiceSettings({ modelId: models[0]?.id ?? null });
  audit("info", "credentials", "ElevenLabs API ключ е записан (криптиран)");
  log("ok", "voice", `ElevenLabs свързан · план ${sub.tier || "?"} · модел ${voiceSettings().modelId}`);
  return { tier: sub.tier, models };
}
export function disconnectElevenLabs() {
  secrets.get().elevenlabs = null;
  secrets.save();
  audit("info", "credentials", "ElevenLabs ключът е изтрит");
}
export const elevenConnected = () => Boolean(secrets.get().elevenlabs?.apiKey);

/** Everything the Voice page needs (no key). */
export async function voiceStatus({ withRemote = true } = {}) {
  const base = { connected: elevenConnected(), settings: voiceSettings(), usage: usage() };
  if (!base.connected || !withRemote) return base;
  try {
    const [sub, voicesRaw, models] = await Promise.all([el("/v1/user/subscription"), el("/v1/voices"), loadModels()]);
    const voices = (voicesRaw.voices || []).map((v) => {
      const l = v.labels || {};
      const jarvis = /british|english/i.test(l.accent || "") && /male/i.test(l.gender || "") && !/female/i.test(l.gender || "") && /calm|deep|confident|warm|narrat|meditat|serious|mature|professional/i.test(`${l.description || ""} ${l.descriptive || ""} ${l.use_case || ""} ${l.age || ""}`);
      return { id: v.voice_id, name: v.name, category: v.category, accent: l.accent || "", gender: l.gender || "", age: l.age || "", description: l.description || l.descriptive || "", useCase: l.use_case || "", jarvis };
    }).sort((a, b) => Number(b.jarvis) - Number(a.jarvis) || a.name.localeCompare(b.name));
    return { ...base, plan: { tier: sub.tier, used: sub.character_count, limit: sub.character_limit, resetsAt: sub.next_character_count_reset_unix ? sub.next_character_count_reset_unix * 1000 : null }, voices, models };
  } catch (err) {
    return { ...base, error: err.message };
  }
}

// ── synthesis ──
function cacheFile(key) {
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  return path.join(CACHE_DIR, `${key}.mp3`);
}
function pruneCache() {
  try {
    const files = fs.readdirSync(CACHE_DIR).map((f) => ({ f, st: fs.statSync(path.join(CACHE_DIR, f)) }));
    let total = files.reduce((s, x) => s + x.st.size, 0);
    for (const x of files.sort((a, b) => a.st.atimeMs - b.st.atimeMs)) {
      if (total <= CACHE_MAX) break;
      fs.rmSync(path.join(CACHE_DIR, x.f), { force: true });
      total -= x.st.size;
    }
  } catch {}
}

/** One chunk of speech (≤ 600 chars). Returns { audio: Buffer, cached }. */
export async function synthesize(text, { voiceId = null } = {}) {
  const s = voiceSettings();
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 600);
  if (!clean) throw Object.assign(new Error("Празен текст."), { status: 400 });
  // ElevenLabs is a cloud service: never in strict-offline
  if (!networkAllowed()) throw Object.assign(new Error("Режим „строго офлайн“: облачният глас (ElevenLabs) е изключен."), { status: 409 });
  if (!elevenConnected()) throw Object.assign(new Error("ElevenLabs не е свързан."), { status: 409 });
  // ElevenLabs is a cloud service: not when the Voice Studio picked another engine
  if (["piper", "browser"].includes(studioSettings().tts) && !voiceId) throw Object.assign(new Error("Voice Studio ползва друг двигател."), { status: 409 });
  if (studioSettings().mute) throw Object.assign(new Error("Гласът е заглушен."), { status: 409 });
  const vid = voiceId || s.voiceId;
  if (!vid) throw Object.assign(new Error("Избери глас в Nexora › Глас."), { status: 409 });
  if (!s.modelId) throw Object.assign(new Error("Няма избран модел."), { status: 409 });
  const voice_settings = { stability: s.stability, similarity_boost: s.similarity, style: s.style, use_speaker_boost: s.speakerBoost, speed: s.speed };
  const key = crypto.createHash("sha256").update(JSON.stringify([clean, vid, s.modelId, voice_settings])).digest("hex").slice(0, 32);
  const file = cacheFile(key);
  if (fs.existsSync(file)) {
    const now = new Date();
    fs.utimesSync(file, now, now);
    addUsage(clean.length, true);
    return { audio: fs.readFileSync(file), cached: true };
  }
  const u = usage();
  if (s.monthlyCharCap && u.chars + clean.length > s.monthlyCharCap) throw Object.assign(new Error(`Месечният лимит на гласа в NEXORA (${s.monthlyCharCap} знака) е достигнат — увеличи го в Nexora › Глас.`), { status: 429, cap: true });
  const audio = await el(`/v1/text-to-speech/${encodeURIComponent(vid)}?output_format=mp3_44100_128`, { method: "POST", accept: "audio/mpeg", body: { text: clean, model_id: s.modelId, voice_settings } });
  if (!audio?.length) throw Object.assign(new Error("ElevenLabs върна празно аудио."), { status: 502 });
  fs.writeFileSync(file, audio);
  addUsage(clean.length, false);
  pruneCache();
  return { audio, cached: false };
}

export function mountVoiceApi(api) {
  const wrap = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (err) {
      res.status(err.status || (err.issues ? 400 : 500)).json({ error: err.issues ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : err.message, cap: Boolean(err.cap) });
    }
  };
  api.get("/voice", wrap(async (req, res) => res.json(await voiceStatus({ withRemote: req.query.light !== "1" }))));
  api.post("/voice/connect", wrap(async (req, res) => res.json(await connectElevenLabs(req.body?.apiKey))));
  api.delete("/voice/connect", wrap(async (_req, res) => {
    disconnectElevenLabs();
    res.json({ ok: true });
  }));
  api.put("/voice/settings", wrap(async (req, res) => res.json(setVoiceSettings(req.body || {}))));
  // ── Voice Studio: local AI and voice ──
  api.get("/voice/local", wrap(async (req, res) => res.json(req.query.light === "1" ? await lightStatus() : await localStatus())));
  api.put("/voice/studio", wrap(async (req, res) => res.json(setStudioSettings(req.body || {}))));
  // speech-to-text on THIS computer (local Whisper): WAV in, text out — the audio is deleted right after
  api.post("/voice/stt", express.raw({ type: ["audio/wav", "audio/x-wav", "application/octet-stream"], limit: MAX_WAV + 1024 }), wrap(async (req, res) => res.json(await transcribe(req.body, { lang: req.query.lang ? String(req.query.lang).slice(0, 5) : null }))));
  api.post("/voice/tts-local", wrap(async (req, res) => {
    if (studioSettings().mute) return res.status(409).json({ error: "Гласът е заглушен." });
    const r = await piperSpeak(req.body?.text);
    res.setHeader("content-type", "audio/wav");
    res.setHeader("x-nexora-cached", r.cached ? "1" : "0");
    res.end(r.audio);
  }));
  api.post("/voice/tts", wrap(async (req, res) => {
    const r = await synthesize(req.body?.text, { voiceId: req.body?.voiceId || null });
    res.setHeader("content-type", "audio/mpeg");
    res.setHeader("x-nexora-cached", r.cached ? "1" : "0");
    res.end(r.audio);
  }));
}
