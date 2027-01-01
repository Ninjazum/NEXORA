// Pure voice helpers (no DOM, unit-tested in Node): the VAD state machine, wake-word matching, 16 kHz WAV encoding
// and text chunking for speech.

/**
 * Voice activity detection on frame energy. Feed it (rms, timeMs) per audio frame. An utterance STARTS after
 * minSpeechMs of voice, ENDS after endSilenceMs of silence; while Nexora speaks, the voice must last bargeInMs to
 * interrupt him. The noise floor adapts while it is quiet; "voice" = rms above floor × sensitivity.
 */
export class Vad {
  constructor({ minSpeechMs = 300, endSilenceMs = 700, bargeInMs = 900, sensitivity = 3, minRms = 0.006, calibrateMs = 500 } = {}) {
    Object.assign(this, { minSpeechMs, endSilenceMs, bargeInMs, sensitivity, minRms, calibrateMs });
    this.t0 = null;
    this.calib = [];
    this.floor = minRms;
    this.state = "silence"; // silence → maybe → speech → (end) silence
    this.voiceSince = null;
    this.quietSince = null;
  }
  /** Returns an event: null | "start" | "end" | "bargein". speaking = Nexora is talking right now. */
  push(rms, t, { speaking = false } = {}) {
    // the first half second only listens to the room (fan, street) to learn its level
    this.t0 ??= t;
    if (t - this.t0 < this.calibrateMs) {
      this.calib.push(rms);
      this.floor = Math.max(this.minRms, this.calib.reduce((a, b) => a + b, 0) / this.calib.length);
      return null;
    }
    const thr = Math.max(this.minRms, this.floor * this.sensitivity);
    const voice = rms > thr;
    if (!voice && this.state !== "speech") this.floor = this.floor * 0.95 + rms * 0.05; // learn the room only when quiet
    if (this.state === "silence" || this.state === "maybe") {
      if (!voice) {
        this.state = "silence";
        this.voiceSince = null;
        return null;
      }
      this.voiceSince ??= t;
      this.state = "maybe";
      const need = speaking ? this.bargeInMs : this.minSpeechMs;
      if (t - this.voiceSince >= need) {
        this.state = "speech";
        this.quietSince = null;
        return speaking ? "bargein" : "start";
      }
      return null;
    }
    // in speech; a sound that never stops (a fan switched on) slowly becomes the new floor
    if (voice) {
      this.quietSince = null;
      if (t - this.voiceSince > 8000) this.floor = this.floor * 0.99 + rms * 0.01;
      return null;
    }
    this.quietSince ??= t;
    if (t - this.quietSince >= this.endSilenceMs) {
      this.state = "silence";
      this.voiceSince = null;
      return "end";
    }
    return null;
  }
  reset() {
    this.state = "silence";
    this.voiceSince = this.quietSince = null;
  }
}

export const rmsOf = (samples) => {
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return Math.sqrt(s / Math.max(1, samples.length));
};

// the wake phrase as speech recognition tends to write it (Latin and Cyrillic, with common mishearings)
const norm = (t) => String(t || "").toLowerCase().normalize("NFC").replace(/[.,!?;:"'„“”«»—–-]/g, " ").replace(/\s+/g, " ").trim();
export function wakeVariants(phrase = "nexora") {
  const p = norm(phrase);
  const v = new Set([p]);
  if (p === "nexora") ["nexora", "next ora", "nexo ra", "nex ora", "nexura", "neksora", "нексора", "некс ора", "нексура", "некора", "нексорa", "некзора"].forEach((x) => v.add(x));
  return [...v];
}
/** Does the transcript start with the wake phrase? Returns { woke, rest } (rest = the command after it). */
export function wakeMatch(text, phrase = "nexora") {
  const t = norm(text).replace(/^(хей|hey|ей|ok|ок|окей|okay)\s+/, "");
  for (const w of wakeVariants(phrase).sort((a, b) => b.length - a.length)) {
    if (t === w || t.startsWith(`${w} `)) return { woke: true, rest: t.slice(w.length).trim() };
  }
  return { woke: false, rest: "" };
}

/** Float32 mono at `rate` → 16 kHz 16-bit PCM WAV bytes (what Whisper wants). */
export function toWav16k(samples, rate) {
  const ratio = rate / 16000;
  const n = Math.floor(samples.length / ratio);
  const out = new Int16Array(n);
  for (let i = 0; i < n; i++) {
    // average the source samples that fall into this output sample (a simple low-pass while decimating)
    const a = Math.floor(i * ratio), b = Math.min(samples.length, Math.floor((i + 1) * ratio));
    let s = 0;
    for (let j = a; j < b; j++) s += samples[j];
    const v = Math.max(-1, Math.min(1, s / Math.max(1, b - a)));
    out[i] = v < 0 ? v * 0x8000 : v * 0x7fff;
  }
  const buf = new ArrayBuffer(44 + out.length * 2);
  const d = new DataView(buf);
  const str = (o, s) => [...s].forEach((c, i) => d.setUint8(o + i, c.charCodeAt(0)));
  str(0, "RIFF");
  d.setUint32(4, 36 + out.length * 2, true);
  str(8, "WAVE");
  str(12, "fmt ");
  d.setUint32(16, 16, true);
  d.setUint16(20, 1, true); // PCM
  d.setUint16(22, 1, true); // mono
  d.setUint32(24, 16000, true);
  d.setUint32(28, 32000, true);
  d.setUint16(32, 2, true);
  d.setUint16(34, 16, true);
  str(36, "data");
  d.setUint32(40, out.length * 2, true);
  new Int16Array(buf, 44).set(out);
  return new Uint8Array(buf);
}

/** Sentences packed into chunks of ≤ max chars (170 by default); a sentence longer than max is split at spaces. */
export function speechChunks(text, max = 170) {
  const sentences = String(text || "").replace(/\s+/g, " ").trim().match(/[^.!?…]+[.!?…]*\s*/g) || [];
  const out = [];
  let cur = "";
  const flush = () => {
    if (cur.trim()) out.push(cur.trim());
    cur = "";
  };
  for (let s of sentences) {
    while (s.length > max) {
      const cut = s.lastIndexOf(" ", max);
      const at = cut > max * 0.4 ? cut : max;
      flush();
      out.push(s.slice(0, at).trim());
      s = s.slice(at);
    }
    if ((cur + s).length > max) flush();
    cur += s;
  }
  flush();
  return out.filter(Boolean);
}
