// Nexora voice in the browser: ElevenLabs audio from NEXORA, played through a light "AI assistant" effect chain
// (presence, compression, a short room reverb and a faint doubled layer), sentence by sentence so speech starts fast.
// Falls back to the browser voice when ElevenLabs is not set up or the monthly cap is reached.

export function cleanForSpeech(md) {
  return String(md || "")
    .replace(/```[\s\S]*?```/g, " (кодът е в конзолата) ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/https?:\/\/\S+/g, "линк")
    .replace(/^\s*[-*•]\s+/gm, "")
    .replace(/[*_#>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** Sentences packed into chunks of ≤ max chars; the whole text cut at a sentence end near `limit`. */
export function chunkText(text, { limit = 700, max = 260 } = {}) {
  let t = text;
  if (t.length > limit) {
    const cut = t.slice(0, limit);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("! "), cut.lastIndexOf("? "));
    t = (end > limit * 0.5 ? cut.slice(0, end + 1) : cut) + " Останалото е в конзолата.";
  }
  const sentences = t.match(/[^.!?…]+[.!?…]*\s*/g) || [t];
  const out = [];
  let cur = "";
  for (const s of sentences) {
    if ((cur + s).length > max && cur) {
      out.push(cur.trim());
      cur = "";
    }
    cur += s;
  }
  if (cur.trim()) out.push(cur.trim());
  return out.flatMap((c) => (c.length > 590 ? c.match(/.{1,580}(\s|$)/g) : [c]));
}

function impulse(ctx, seconds = 0.55, decay = 3.2) {
  const len = Math.floor(ctx.sampleRate * seconds);
  const buf = ctx.createBuffer(2, len, ctx.sampleRate);
  for (let ch = 0; ch < 2; ch++) {
    const d = buf.getChannelData(ch);
    for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** decay;
  }
  return buf;
}

export function createNexoraVoice({ onSpeak, onLevel, onFallback }) {
  let ctx = null, chain = null, status = null, session = 0, current = null, raf = 0;

  async function refreshStatus() {
    status = await fetch("/api/voice?light=1").then((r) => (r.ok ? r.json() : null)).catch(() => null);
    return status;
  }
  const ready = () => Boolean(status?.connected && status.settings?.enabled && status.settings?.voiceId);

  function build() {
    ctx = new AudioContext();
    const input = ctx.createGain();
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 85;
    const low = ctx.createBiquadFilter();
    low.type = "lowshelf";
    low.frequency.value = 220;
    low.gain.value = -1.5;
    const presence = ctx.createBiquadFilter();
    presence.type = "peaking";
    presence.frequency.value = 3000;
    presence.Q.value = 0.9;
    presence.gain.value = 2.5;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -20;
    comp.ratio.value = 3;
    comp.attack.value = 0.005;
    comp.release.value = 0.15;
    const dry = ctx.createGain();
    const wet = ctx.createGain();
    const verb = ctx.createConvolver();
    verb.buffer = impulse(ctx);
    // faint doubled layer 11 ms later → the slightly "synthetic" sheen of an AI assistant
    const dbl = ctx.createDelay(0.05);
    dbl.delayTime.value = 0.011;
    const dblGain = ctx.createGain();
    const out = ctx.createGain();
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    input.connect(hp).connect(low).connect(presence).connect(comp);
    comp.connect(dry).connect(out);
    comp.connect(verb).connect(wet).connect(out);
    comp.connect(dbl).connect(dblGain).connect(out);
    out.connect(analyser).connect(ctx.destination);
    chain = { input, dry, wet, dblGain, analyser };
    setEffect(effectLevel());
  }
  const effectLevel = () => Number(localStorage.getItem("nx.voice.fx") ?? 0.5);
  function setEffect(v) {
    localStorage.setItem("nx.voice.fx", String(v));
    if (!chain) return;
    chain.dry.gain.value = 1;
    chain.wet.gain.value = 0.28 * v;
    chain.dblGain.gain.value = 0.22 * v;
  }

  function meter(on) {
    cancelAnimationFrame(raf);
    if (!on) return onLevel?.(0);
    const buf = new Uint8Array(chain.analyser.fftSize);
    const loop = () => {
      chain.analyser.getByteTimeDomainData(buf);
      let sum = 0;
      for (const v of buf) sum += ((v - 128) / 128) ** 2;
      onLevel?.(Math.min(1, Math.sqrt(sum / buf.length) * 4));
      raf = requestAnimationFrame(loop);
    };
    loop();
  }

  async function fetchChunk(text, voiceId = null) {
    const r = await fetch("/api/voice/tts", { method: "POST", headers: { "content-type": "application/json", "x-nexora": "1" }, body: JSON.stringify({ text, voiceId }) });
    if (!r.ok) {
      const e = await r.json().catch(() => ({}));
      throw Object.assign(new Error(e.error || `HTTP ${r.status}`), { status: r.status, cap: e.cap });
    }
    return ctx.decodeAudioData(await r.arrayBuffer());
  }

  function play(buffer, my) {
    return new Promise((resolve) => {
      if (my !== session) return resolve();
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.connect(chain.input);
      src.onended = resolve;
      current = src;
      src.start();
    });
  }

  /** Speak a reply. Returns false if the caller should use the browser voice instead. */
  async function speak(text, { voiceId = null, chunkChars = 170 } = {}) {
    if (!status) await refreshStatus();
    if (voiceId ? !status?.connected : !ready()) return false;
    cancel();
    const my = ++session;
    if (!ctx) build();
    if (ctx.state === "suspended") await ctx.resume().catch(() => {});
    const chunks = chunkText(cleanForSpeech(text), { limit: status.settings?.maxCharsPerReply ?? 700, max: chunkChars });
    if (!chunks.length) return true;
    try {
      let next = fetchChunk(chunks[0], voiceId);
      onSpeak?.(true);
      meter(true);
      for (let i = 0; i < chunks.length; i++) {
        const buf = await next;
        if (my !== session) return true;
        if (i + 1 < chunks.length) next = fetchChunk(chunks[i + 1], voiceId); // prefetch while this one plays
        await play(buf, my);
      }
    } catch (err) {
      if (my !== session) return true;
      onFallback?.(err);
      if (err.cap || err.status === 409) return false;
    } finally {
      if (my === session) {
        meter(false);
        onSpeak?.(false);
      }
    }
    return true;
  }

  function cancel() {
    session++;
    try {
      current?.stop();
    } catch {}
    current = null;
    if (chain) meter(false);
    onSpeak?.(false);
  }

  return { speak, cancel, refreshStatus, setEffect, effectLevel, get ready() { return ready(); }, get status() { return status; } };
}
