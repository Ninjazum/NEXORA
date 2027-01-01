// Local AI and voice — everything that can run on THIS computer, with an honest status of what is installed:
//   • hardware: RAM, CPU, GPU / VRAM → which local models fit (Ollama LLM, Whisper size)
//   • speech-to-text on this computer: whisper.cpp (NEXORA_WHISPER_CPP + NEXORA_WHISPER_MODEL) or faster-whisper
//     in Python (NEXORA_FW_MODEL_DIR, a LOCAL model folder; downloads are forbidden). Audio is processed in a temp
//     folder that is deleted right after; nothing leaves the machine.
//   • text-to-speech on this computer: Piper (NEXORA_PIPER + NEXORA_PIPER_VOICE), cached like ElevenLabs
//   • Voice Studio settings: engines, wake word, VAD timings, barge-in, chunk size, mute
// NEXORA never downloads or installs a model by itself — the status says what to install and how.
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFile, spawn } from "node:child_process";
import { z } from "zod";
import { kvGet, kvSet } from "../core/db.js";
import { DATA_DIR, ROOT_DIR } from "../config.js";
import { bus } from "../bus.js";
import { gatewaySettings, isLocalUrl } from "../ai-gateway.js";
import { pythonCommand } from "../core/python.js";
import { freeMemory } from "../system.js";

// ── Voice Studio settings ──
const Studio = z.object({
  tts: z.enum(["auto", "elevenlabs", "piper", "browser"]), // auto: ElevenLabs → Piper → browser (local voices only in strict-offline)
  stt: z.enum(["auto", "local", "browser"]), // auto: local Whisper if installed, else the browser's (cloud) recognition
  wakeWord: z.boolean(),
  wakePhrase: z.string().min(3).max(30),
  bargeIn: z.boolean(),
  mute: z.boolean(),
  chunkChars: z.number().int().min(60).max(400),
  lang: z.string().regex(/^(auto|[a-z]{2})$/),
  // VAD (ms): speech must last minSpeechMs to count, an utterance ends after endSilenceMs of silence, and the
  // voice must last bargeInMs while Nexora speaks to interrupt him (longer → his own echo does not cut him off)
  vad: z.object({ minSpeechMs: z.number().int().min(100).max(2000), endSilenceMs: z.number().int().min(300).max(3000), bargeInMs: z.number().int().min(200).max(3000), sensitivity: z.number().min(1.2).max(8) }),
});
const DEFAULTS = { tts: "auto", stt: "auto", wakeWord: false, wakePhrase: "nexora", bargeIn: true, mute: false, chunkChars: 170, lang: "bg", vad: { minSpeechMs: 300, endSilenceMs: 700, bargeInMs: 900, sensitivity: 3 } };
export const studioSettings = () => {
  const s = kvGet("voice.studio", {});
  return { ...DEFAULTS, ...s, vad: { ...DEFAULTS.vad, ...(s.vad || {}) } };
};
export function setStudioSettings(patch) {
  const cur = studioSettings();
  const next = Studio.parse({ ...cur, ...patch, vad: { ...cur.vad, ...(patch.vad || {}) } });
  kvSet("voice.studio", next);
  bus.emit("voice.studio", next);
  return next;
}

// ── hardware ──
const run = (file, args, { timeout = 8000, env = null, cwd = undefined, input = null } = {}) =>
  new Promise((resolve) => {
    const p = execFile(file, args, { timeout, windowsHide: true, maxBuffer: 4 * 1048576, env: env || process.env, cwd, shell: false }, (err, stdout, stderr) => resolve({ ok: !err, code: err?.code ?? 0, stdout: String(stdout || ""), stderr: String(stderr || ""), err }));
    if (input != null) {
      p.stdin.end(input);
    }
  });
let hwCache = null;
export async function hardware() {
  if (hwCache && Date.now() - hwCache.at < 10 * 60e3) return hwCache.v;
  const gpus = [];
  const smi = await run("nvidia-smi", ["--query-gpu=name,memory.total", "--format=csv,noheader,nounits"]);
  if (smi.ok) for (const l of smi.stdout.trim().split(/\r?\n/).filter(Boolean)) {
    const [name, mb] = l.split(",").map((x) => x.trim());
    gpus.push({ name, vramGb: +(Number(mb) / 1024).toFixed(1), source: "nvidia-smi", cuda: true });
  }
  if (!gpus.length && process.platform === "win32") {
    const ps = await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", "Get-CimInstance Win32_VideoController | Select-Object Name,AdapterRAM | ConvertTo-Json -Compress"]);
    if (ps.ok) try {
      for (const g of [].concat(JSON.parse(ps.stdout || "[]"))) if (g?.Name) gpus.push({ name: g.Name, vramGb: g.AdapterRAM ? +(g.AdapterRAM / 1073741824).toFixed(1) : null, source: "Windows (AdapterRAM — показва най-много 4 GB)", cuda: false });
    } catch {}
  }
  // Apple Silicon: the GPU uses the computer's own memory, so there is no separate video memory to report
  if (!gpus.length && process.platform === "darwin" && process.arch === "arm64") gpus.push({ name: `${(os.cpus()[0]?.model || "Apple").trim()} GPU`, vramGb: null, source: "Apple Silicon (обща памет)", cuda: false, unified: true });
  const v = { ramGb: +(os.totalmem() / 1073741824).toFixed(1), freeRamGb: +(freeMemory() / 1073741824).toFixed(1), cpu: (os.cpus()[0]?.model || "?").trim(), cores: os.cpus().length, platform: `${os.platform()} ${os.arch()}`, gpus };
  hwCache = { at: Date.now(), v };
  return v;
}
/** Which local models fit this machine (conservative: leave room for the system and the browser). */
export function recommend(hw) {
  const vram = Math.max(0, ...hw.gpus.filter((g) => g.cuda).map((g) => g.vramGb || 0));
  const ram = hw.ramGb;
  const unified = hw.gpus.some((g) => g.unified);
  const llm = vram >= 16 ? { model: "qwen3:14b", why: `${vram} GB видео памет — 14B модел се побира изцяло в GPU` } : vram >= 8 ? { model: "qwen3:8b", why: `${vram} GB видео памет — 8B модел (Q4) се побира в GPU` } : vram >= 6 ? { model: "qwen3:4b", why: `${vram} GB видео памет` } : unified && ram >= 16 ? { model: ram >= 32 ? "qwen3:8b" : "qwen3:4b", why: `Apple Silicon с ${ram} GB обща памет — моделът работи на GPU` } : ram >= 32 ? { model: "qwen3:8b", why: `без подходящ NVIDIA GPU; ${ram} GB RAM — 8B на процесора (бавно, но работи)` } : ram >= 16 ? { model: "qwen3:4b", why: `без подходящ GPU; ${ram} GB RAM` } : { model: "qwen3:1.7b", why: `малко памет (${ram} GB) — само малък модел` };
  const whisper = vram >= 6 ? { model: "large-v3-turbo", why: "GPU с достатъчно памет — най-точно за български" } : vram >= 3 || ram >= 16 ? { model: "small", why: "добър баланс за български на процесора" } : { model: "base", why: "малко ресурси — по-неточно за български" };
  return {
    llm: { ...llm, install: `ollama pull ${llm.model}`, note: "Инсталира се от теб (Ollama от ollama.com). NEXORA не тегли модели сама." },
    whisper: { ...whisper, cpp: `whisper.cpp: свали ggml-${whisper.model}.bin и задай NEXORA_WHISPER_CPP (whisper-cli) и NEXORA_WHISPER_MODEL в .env`, python: `faster-whisper: python -m pip install faster-whisper, свали модела „${whisper.model}“ в папка и задай NEXORA_FW_MODEL_DIR` },
    tts: { model: "Piper", install: "Piper (github.com/rhasspy/piper) + глас .onnx; задай NEXORA_PIPER и NEXORA_PIPER_VOICE. Без него: гласовете на системата (Windows: Настройки › Час и език › Говор; macOS: System Settings › Accessibility › Spoken Content) — добави български." },
  };
}

// ── engines (what is installed) ──
const exists = (p) => Boolean(p) && fs.existsSync(p);
/** A wrapper script (.js / .mjs) is run with node; anything else is the binary itself. */
const cmdOf = (bin) => (/\.(m?js)$/.test(bin) ? { file: process.execPath, pre: [bin] } : { file: bin, pre: [] });
let pyCache = null;
async function fasterWhisper() {
  const dir = process.env.NEXORA_FW_MODEL_DIR;
  if (!dir) return { ready: false, why: "не е зададена NEXORA_FW_MODEL_DIR (папка с локален модел)" };
  if (!exists(dir)) return { ready: false, why: `папката ${dir} не съществува` };
  if (!pyCache || Date.now() - pyCache.at > 10 * 60e3) {
    const py = pythonCommand();
    const r = py ? await run(py, ["-I", "-c", "import faster_whisper;print(faster_whisper.__version__)"], { timeout: 20000 }) : { ok: false, stdout: "" };
    pyCache = { at: Date.now(), ok: r.ok, v: r.stdout.trim() };
  }
  return pyCache.ok ? { ready: true, engine: "faster-whisper", model: path.basename(dir), version: pyCache.v } : { ready: false, why: "Python пакетът faster-whisper не е инсталиран" };
}
export async function sttStatus() {
  const bin = process.env.NEXORA_WHISPER_CPP, model = process.env.NEXORA_WHISPER_MODEL;
  if (bin || model) {
    if (!exists(bin)) return { ready: false, engine: "whisper.cpp", why: `NEXORA_WHISPER_CPP не сочи към съществуващ файл` };
    if (!exists(model)) return { ready: false, engine: "whisper.cpp", why: `NEXORA_WHISPER_MODEL не сочи към съществуващ модел` };
    return { ready: true, engine: "whisper.cpp", model: path.basename(model) };
  }
  const fw = await fasterWhisper();
  if (fw.ready) return fw;
  return { ready: false, engine: null, why: `няма локален Whisper — ${fw.why}` };
}
export function piperStatus() {
  const bin = process.env.NEXORA_PIPER, voice = process.env.NEXORA_PIPER_VOICE;
  if (!bin && !voice) return { ready: false, why: "Piper не е настроен (NEXORA_PIPER, NEXORA_PIPER_VOICE)" };
  if (!exists(bin)) return { ready: false, why: "NEXORA_PIPER не сочи към съществуващ файл" };
  if (!exists(voice)) return { ready: false, why: "NEXORA_PIPER_VOICE не сочи към съществуващ глас (.onnx)" };
  return { ready: true, engine: "piper", voice: path.basename(voice) };
}

// ── speech-to-text (one at a time; temp folder deleted after) ──
export const MAX_WAV = 12 * 1048576; // ~6 min of 16 kHz mono
let sttBusy = Promise.resolve();
export function isWav(buf) {
  return Buffer.isBuffer(buf) && buf.length > 44 && buf.subarray(0, 4).toString() === "RIFF" && buf.subarray(8, 12).toString() === "WAVE";
}
export async function transcribe(wav, { lang = null } = {}) {
  if (!isWav(wav)) throw Object.assign(new Error("Очаква се WAV аудио."), { status: 400 });
  if (wav.length > MAX_WAV) throw Object.assign(new Error("Записът е твърде дълъг."), { status: 413 });
  const st = await sttStatus();
  if (!st.ready) throw Object.assign(new Error(`Локалното разпознаване на реч не е налично: ${st.why}`), { status: 409 });
  const language = lang || studioSettings().lang || "bg";
  const job = sttBusy.then(async () => {
    const work = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-stt-"));
    const t0 = Date.now();
    try {
      const inWav = path.join(work, "in.wav");
      fs.writeFileSync(inWav, wav);
      const env = { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT || "", TEMP: work, TMP: work, TMPDIR: work, HF_HUB_OFFLINE: "1", TRANSFORMERS_OFFLINE: "1", PYTHONNOUSERSITE: "1" };
      if (st.engine === "whisper.cpp") {
        const { file, pre } = cmdOf(process.env.NEXORA_WHISPER_CPP);
        const r = await run(file, [...pre, "-m", process.env.NEXORA_WHISPER_MODEL, "-f", inWav, "-l", language === "auto" ? "auto" : language, "-nt", "-otxt", "-of", path.join(work, "out")], { timeout: 120000, env, cwd: work });
        const out = path.join(work, "out.txt");
        if (!r.ok || !fs.existsSync(out)) throw Object.assign(new Error(`whisper.cpp: ${(r.stderr || r.err?.message || "грешка").trim().split("\n").slice(-1)[0].slice(0, 200)}`), { status: 500 });
        return { text: fs.readFileSync(out, "utf8").replace(/\s+/g, " ").trim(), engine: "whisper.cpp", model: st.model, language, ms: Date.now() - t0 };
      }
      const r = await run(pythonCommand(), ["-I", path.join(ROOT_DIR, "server", "voice", "stt_faster.py"), process.env.NEXORA_FW_MODEL_DIR, inWav, language], { timeout: 180000, env, cwd: work });
      const line = r.stdout.trim().split(/\r?\n/).pop() || "{}";
      let j = {};
      try {
        j = JSON.parse(line);
      } catch {}
      if (!r.ok || j.error || typeof j.text !== "string") throw Object.assign(new Error(`faster-whisper: ${(j.error || r.stderr.trim().split("\n").pop() || "грешка").slice(0, 200)}`), { status: 500 });
      return { text: j.text, engine: "faster-whisper", model: st.model, language: j.language || language, ms: Date.now() - t0 };
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  });
  sttBusy = job.catch(() => {});
  return job;
}

// ── Piper text-to-speech (cached) ──
const TTS_CACHE = () => path.join(DATA_DIR, "tts-cache");
export async function piperSpeak(text) {
  const st = piperStatus();
  if (!st.ready) throw Object.assign(new Error(`Piper не е наличен: ${st.why}`), { status: 409 });
  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 600);
  if (!clean) throw Object.assign(new Error("Празен текст."), { status: 400 });
  const key = crypto.createHash("sha256").update(JSON.stringify(["piper", clean, st.voice])).digest("hex").slice(0, 32);
  fs.mkdirSync(TTS_CACHE(), { recursive: true });
  const file = path.join(TTS_CACHE(), `${key}.wav`);
  if (fs.existsSync(file)) return { audio: fs.readFileSync(file), cached: true };
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-tts-"));
  try {
    const out = path.join(work, "out.wav");
    const { file: bin, pre } = cmdOf(process.env.NEXORA_PIPER);
    const r = await new Promise((resolve) => {
      const p = spawn(bin, [...pre, "--model", process.env.NEXORA_PIPER_VOICE, "--output_file", out], { cwd: work, windowsHide: true, shell: false, env: { PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT || "", TEMP: work, TMP: work, TMPDIR: work } });
      let err = "";
      p.stderr.on("data", (d) => (err += d).length > 3000 && (err = err.slice(-3000)));
      const t = setTimeout(() => p.kill(), 60000);
      p.on("close", (code) => (clearTimeout(t), resolve({ code, err })));
      p.on("error", (e) => (clearTimeout(t), resolve({ code: -1, err: e.message })));
      p.stdin.end(clean);
    });
    if (r.code !== 0 || !fs.existsSync(out)) throw Object.assign(new Error(`Piper: ${String(r.err).trim().split("\n").pop()?.slice(0, 200) || "грешка"}`), { status: 500 });
    const audio = fs.readFileSync(out);
    if (!isWav(audio)) throw Object.assign(new Error("Piper не върна WAV."), { status: 500 });
    fs.writeFileSync(file, audio);
    return { audio, cached: false };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

/** Everything the Voice Studio shows. */
export async function localStatus() {
  const [hw, stt] = await Promise.all([hardware(), sttStatus()]);
  const g = gatewaySettings();
  let ollama = { configured: Boolean(g.ollamaModel), model: g.ollamaModel || null, url: g.ollamaUrl, local: isLocalUrl(g.ollamaUrl), installed: null, error: null };
  try {
    const { ollamaModels } = await import("../ai-ollama.js");
    ollama.installed = await ollamaModels();
  } catch (err) {
    ollama.error = `Ollama не отговаря на ${g.ollamaUrl}`;
  }
  return { hardware: hw, recommend: recommend(hw), ollama, stt, piper: piperStatus(), settings: studioSettings(), privacy: g.privacy };
}

/** For the HUD: settings and what is installed, without the hardware probe. */
export async function lightStatus() {
  return { settings: studioSettings(), stt: await sttStatus(), piper: piperStatus(), privacy: gatewaySettings().privacy };
}
