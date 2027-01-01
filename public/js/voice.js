// Voice I/O: speech recognition (Web Speech API — NOTE: in Chrome / Edge the audio goes to the browser maker's cloud),
// live mic level, and text-to-speech with the browser's voices (localOnly → only voices that run on this computer).
import { speechChunks } from "./voice-core.js";

const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;

export function createVoice({ lang = "bg-BG", onInterim, onFinal, onState, onLevel, onSpeak }) {
  let rec = null;
  let listening = false;
  let audio = null; // { ctx, stream, raf }
  let finalText = "";

  async function startLevel() {
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
      const ctx = new AudioContext();
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      const buf = new Uint8Array(an.fftSize);
      const loop = () => {
        an.getByteTimeDomainData(buf);
        let sum = 0;
        for (const v of buf) sum += ((v - 128) / 128) ** 2;
        onLevel?.(Math.min(1, Math.sqrt(sum / buf.length) * 5));
        audio.raf = requestAnimationFrame(loop);
      };
      audio = { ctx, stream, raf: 0 };
      loop();
    } catch {
      /* level meter is cosmetic; recognition still works */
    }
  }

  function stopLevel() {
    if (!audio) return;
    cancelAnimationFrame(audio.raf);
    audio.stream.getTracks().forEach((t) => t.stop());
    audio.ctx.close();
    audio = null;
    onLevel?.(0);
  }

  function start() {
    if (!Recognition || listening) return;
    cancelSpeak();
    rec = new Recognition();
    rec.lang = lang;
    rec.interimResults = true;
    rec.continuous = false;
    rec.maxAlternatives = 1;
    finalText = "";
    rec.onresult = (e) => {
      let interim = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) finalText += r[0].transcript;
        else interim += r[0].transcript;
      }
      onInterim?.((finalText + " " + interim).trim());
    };
    rec.onerror = (e) => {
      if (e.error !== "no-speech" && e.error !== "aborted") onState?.("error", e.error);
    };
    rec.onend = () => {
      listening = false;
      stopLevel();
      onState?.("idle");
      const text = finalText.trim();
      if (text) onFinal?.(text);
    };
    rec.start();
    listening = true;
    onState?.("listening");
    startLevel();
  }

  function stop() {
    if (rec && listening) rec.stop();
  }

  // ── TTS ──
  let voice = null;
  function pickVoice() {
    const voices = speechSynthesis.getVoices();
    const base = lang.split("-")[0];
    voice =
      voices.find((v) => v.lang === lang && /natural|online|neural/i.test(v.name)) ||
      voices.find((v) => v.lang === lang) ||
      voices.find((v) => v.lang?.startsWith(base)) ||
      null;
  }
  if ("speechSynthesis" in window) {
    pickVoice();
    speechSynthesis.onvoiceschanged = pickVoice;
  }

  function clean(md) {
    return md
      .replace(/```[\s\S]*?```/g, " (код в конзолата) ")
      .replace(/`([^`]+)`/g, "$1")
      .replace(/\*\*([^*]+)\*\*/g, "$1")
      .replace(/[*_#>|]/g, " ")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
      .replace(/https?:\/\/\S+/g, "линк")
      .replace(/\s+/g, " ")
      .trim();
  }

  /** Returns false when it cannot speak (no voice, or no LOCAL voice when localOnly). */
  function speak(text, { localOnly = false, chunkChars = 170 } = {}) {
    if (!("speechSynthesis" in window)) return false;
    cancelSpeak();
    const plain = clean(text);
    if (!plain) return true;
    const base = lang.split("-")[0];
    const v = localOnly ? speechSynthesis.getVoices().filter((x) => x.localService).find((x) => x.lang === lang) || speechSynthesis.getVoices().filter((x) => x.localService).find((x) => x.lang?.startsWith(base)) || null : voice;
    if (localOnly && !v) return false;
    const chunks = speechChunks(plain, chunkChars);
    chunks.forEach((chunk, i) => {
      const u = new SpeechSynthesisUtterance(chunk.trim());
      u.lang = v?.lang || lang;
      if (v) u.voice = v;
      u.rate = 1.04;
      u.pitch = 0.95;
      if (i === 0) u.onstart = () => onSpeak?.(true);
      if (i === chunks.length - 1) u.onend = u.onerror = () => onSpeak?.(false);
      speechSynthesis.speak(u);
    });
    return true;
  }

  function cancelSpeak() {
    if ("speechSynthesis" in window && (speechSynthesis.speaking || speechSynthesis.pending)) {
      speechSynthesis.cancel();
      onSpeak?.(false);
    }
  }

  return {
    supported: Boolean(Recognition),
    ttsSupported: "speechSynthesis" in window,
    get listening() { return listening; },
    get voiceName() { return voice?.name ?? null; },
    localVoices: () => ("speechSynthesis" in window ? speechSynthesis.getVoices().filter((x) => x.localService).map((x) => ({ name: x.name, lang: x.lang })) : []),
    start,
    stop,
    toggle: () => (listening ? stop() : start()),
    speak,
    cancelSpeak,
  };
}

// Tiny synthesized UI sounds — no audio files needed.
let sfxCtx = null;
export function sfx(kind, enabled = true) {
  if (!enabled) return;
  try {
    sfxCtx ||= new AudioContext();
    const presets = {
      boot: [[220, 0.12], [330, 0.12], [440, 0.12], [660, 0.3]],
      send: [[880, 0.05], [1320, 0.07]],
      recv: [[660, 0.06], [990, 0.09]],
      tool: [[1500, 0.03]],
      error: [[220, 0.15], [160, 0.25]],
      win: [[523, 0.1], [659, 0.1], [784, 0.1], [1046, 0.35]],
      listen: [[990, 0.06], [1480, 0.08]],
    };
    let at = sfxCtx.currentTime;
    for (const [freq, dur] of presets[kind] || []) {
      const o = sfxCtx.createOscillator();
      const g = sfxCtx.createGain();
      o.type = kind === "error" ? "sawtooth" : "sine";
      o.frequency.value = freq;
      g.gain.setValueAtTime(0.0001, at);
      g.gain.exponentialRampToValueAtTime(0.05, at + 0.01);
      g.gain.exponentialRampToValueAtTime(0.0001, at + dur);
      o.connect(g).connect(sfxCtx.destination);
      o.start(at);
      o.stop(at + dur + 0.02);
      at += dur * 0.8;
    }
  } catch {
    /* audio blocked until first user gesture */
  }
}
