// Local voice in the browser: the microphone → voice activity detection (VAD) → local Whisper on this computer
// (/api/voice/stt) — push-to-talk, the wake word "NEXORA" and barge-in (talk over Jarvis to stop him). Plus the
// Piper player (local text-to-speech). The microphone is open only while it is needed: one utterance, Jarvis
// speaking (for barge-in), or wake-word mode (which you switch on yourself in Jarvis › Глас).
import { Vad, rmsOf, toWav16k, wakeMatch, speechChunks } from "./voice-core.js";

export function createLocalVoice({ getSettings, isSpeaking, stopSpeaking, onCommand, onInterim, onState, onLevel, onError }) {
  let mic = null; // { ctx, stream, node, sink }
  let vad = null;
  let mode = "off"; // off | once | monitor | wake
  let rec = null; // Float32Array[] of the current utterance
  let preroll = [];
  let onceTimer = null;
  let awaitCmd = 0; // wake word heard: the next utterance (within 8 s) is the command
  let wake = false;

  async function openMic() {
    if (mic) return mic;
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const node = ctx.createScriptProcessor(2048, 1, 1);
    const sink = ctx.createGain();
    sink.gain.value = 0;
    src.connect(node);
    node.connect(sink).connect(ctx.destination);
    const s = getSettings();
    vad = new Vad(s.vad);
    const frameMs = (2048 / ctx.sampleRate) * 1000;
    const preFrames = Math.ceil(400 / frameMs);
    node.onaudioprocess = (e) => {
      const frame = new Float32Array(e.inputBuffer.getChannelData(0));
      const r = rmsOf(frame);
      onLevel?.(Math.min(1, r * 6));
      const ev = vad.push(r, ctx.currentTime * 1000, { speaking: isSpeaking() });
      if (rec) rec.push(frame);
      else {
        preroll.push(frame);
        if (preroll.length > preFrames) preroll.shift();
      }
      if (ev === "bargein") {
        stopSpeaking();
        onState?.("bargein");
      }
      if (ev === "start" || ev === "bargein") {
        clearTimeout(onceTimer);
        rec = [...preroll];
        preroll = [];
        onState?.("hearing");
      }
      if (rec && rec.length * frameMs > 30000) finish(); // hard cap: 30 s
      else if (ev === "end" && rec) finish();
    };
    mic = { ctx, stream, node, sink };
    return mic;
  }
  function closeMic() {
    if (!mic) return;
    try {
      mic.node.disconnect();
      mic.stream.getTracks().forEach((t) => t.stop());
      mic.ctx.close();
    } catch {}
    mic = null;
    rec = null;
    preroll = [];
    onLevel?.(0);
  }
  const keepOpen = () => wake || mode === "once" || (mode === "monitor" && isSpeaking());

  async function finish() {
    const frames = rec;
    rec = null;
    if (!frames?.length || !mic) return;
    const n = frames.reduce((a, f) => a + f.length, 0);
    const all = new Float32Array(n);
    let o = 0;
    for (const f of frames) all.set(f, o), (o += f.length);
    const wav = toWav16k(all, mic.ctx.sampleRate);
    const was = mode;
    if (mode === "once") mode = wake ? "wake" : "off";
    onState?.("thinking");
    try {
      const r = await fetch("/api/voice/stt", { method: "POST", headers: { "content-type": "audio/wav", "x-nexora": "1" }, body: wav });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error || `HTTP ${r.status}`);
      const text = String(j.text || "").trim();
      if (wake && was !== "once") {
        if (awaitCmd && Date.now() - awaitCmd < 8000 && text) {
          awaitCmd = 0;
          onCommand?.(text);
        } else {
          const m = wakeMatch(text, getSettings().wakePhrase);
          if (m.woke && m.rest.length > 2) onCommand?.(m.rest);
          else if (m.woke) {
            awaitCmd = Date.now();
            onState?.("wake");
          } // anything else heard in wake mode is ignored (it never leaves this computer)
        }
      } else if (text) onCommand?.(text);
      else onState?.("nothing");
    } catch (err) {
      onError?.(err);
    } finally {
      onState?.(wake ? "wake-idle" : "idle");
      if (!keepOpen()) closeMic();
    }
  }

  return {
    /** Push-to-talk: one utterance through local Whisper. */
    async listenOnce() {
      await openMic();
      mode = "once";
      vad.reset();
      onState?.("listening");
      onInterim?.("слушам…");
      clearTimeout(onceTimer);
      onceTimer = setTimeout(() => {
        if (mode === "once" && !rec) {
          mode = wake ? "wake" : "off";
          onState?.("idle");
          if (!keepOpen()) closeMic();
        }
      }, 8000);
    },
    cancel() {
      mode = wake ? "wake" : "off";
      rec = null;
      if (!keepOpen()) closeMic();
    },
    /** Barge-in: listen while Jarvis speaks (only when the setting is on). */
    async speaking(on) {
      const s = getSettings();
      if (on && s.bargeIn && !s.mute) {
        if (mode === "off") mode = "monitor";
        try {
          await openMic();
        } catch {}
      } else if (!on && mode === "monitor") {
        mode = "off";
        if (!keepOpen() && !rec) closeMic();
      }
    },
    async setWake(on) {
      wake = Boolean(on);
      if (wake) {
        await openMic();
        if (mode === "off" || mode === "monitor") mode = "wake";
        onState?.("wake-idle");
      } else {
        if (mode === "wake") mode = "off";
        awaitCmd = 0;
        if (!keepOpen()) closeMic();
        onState?.("idle");
      }
    },
    get wake() {
      return wake;
    },
    get micOpen() {
      return Boolean(mic);
    },
  };
}

/** Piper (local text-to-speech) player: chunks of ≤ chunkChars, fetched one ahead, cancellable. */
export function createPiperPlayer({ onSpeak }) {
  let ctx = null, session = 0, current = null;
  async function speak(text, chunkChars = 170) {
    const my = ++session;
    ctx ||= new AudioContext();
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    const chunks = speechChunks(text, chunkChars);
    if (!chunks.length) return true;
    const get = async (t) => {
      const r = await fetch("/api/voice/tts-local", { method: "POST", headers: { "content-type": "application/json", "x-nexora": "1" }, body: JSON.stringify({ text: t }) });
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error || `HTTP ${r.status}`);
      return ctx.decodeAudioData(await r.arrayBuffer());
    };
    try {
      let next = get(chunks[0]);
      onSpeak?.(true);
      for (let i = 0; i < chunks.length; i++) {
        const buf = await next;
        if (my !== session) return true;
        if (i + 1 < chunks.length) next = get(chunks[i + 1]);
        await new Promise((res) => {
          const s = ctx.createBufferSource();
          s.buffer = buf;
          s.connect(ctx.destination);
          s.onended = res;
          current = s;
          s.start();
        });
      }
      return true;
    } catch {
      return false;
    } finally {
      if (my === session) onSpeak?.(false);
    }
  }
  function cancel() {
    session++;
    try {
      current?.stop();
    } catch {}
    current = null;
  }
  return { speak, cancel };
}
