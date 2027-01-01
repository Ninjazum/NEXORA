// Phase 3 — the browser's voice logic, tested without a browser: VAD timings (start 300 ms / end 700 ms / barge-in
// 900 ms), the adaptive noise floor, wake-word matching (Latin and Cyrillic mishearings), 16 kHz WAV, 170-char chunks.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Vad, wakeMatch, toWav16k, speechChunks, rmsOf } from "../../public/js/voice-core.js";

const run = (vad, frames, { speaking = false, step = 50 } = {}) => {
  const ev = [];
  let t = vad.__t || 0; // one continuous clock per VAD, like the audio clock
  for (const [rms, ms] of frames) for (let x = 0; x < ms; x += step) {
    const e = vad.push(rms, (t += step), { speaking });
    if (e) ev.push([e, t]);
  }
  vad.__t = t;
  return ev;
};

test("VAD: speech starts after 300 ms of voice and ends after 700 ms of silence", () => {
  const v = new Vad({ minSpeechMs: 300, endSilenceMs: 700, bargeInMs: 900 });
  const ev = run(v, [[0.001, 1000], [0.2, 250], [0.001, 300], [0.2, 1000], [0.001, 1000]]);
  assert.equal(ev.filter(([e]) => e === "start").length, 1, "a 250 ms click is not speech");
  const [start] = ev.find(([e]) => e === "start") ? [ev.find(([e]) => e === "start")[1]] : [];
  assert.ok(start >= 1550 + 300 - 50 && start <= 1550 + 350, `started at ${start}`);
  const end = ev.find(([e]) => e === "end")[1];
  assert.ok(end - 2550 >= 650 && end - 2550 <= 750, `ended ${end - 2550} ms after the voice stopped`);
});

test("VAD: while Nexora speaks it takes 900 ms of voice to barge in", () => {
  const v = new Vad({ minSpeechMs: 300, endSilenceMs: 700, bargeInMs: 900 });
  assert.deepEqual(run(v, [[0.001, 500], [0.2, 600], [0.001, 500]], { speaking: true }), [], "600 ms does not interrupt");
  const ev = run(v, [[0.2, 1000]], { speaking: true });
  assert.equal(ev[0][0], "bargein");
});

test("VAD: the noise floor adapts — a steady fan is not speech", () => {
  const v = new Vad({ minSpeechMs: 300, sensitivity: 3 });
  assert.deepEqual(run(v, [[0.03, 4000]]), [], "constant noise");
  assert.equal(run(v, [[0.3, 400]])[0]?.[0], "start", "real speech over the fan");
});

test("wake word: Latin and Cyrillic, with the command after it", () => {
  assert.deepEqual(wakeMatch("NEXORA, колко е часът?"), { woke: true, rest: "колко е часът" });
  assert.deepEqual(wakeMatch("Нексора пусни брифинга"), { woke: true, rest: "пусни брифинга" });
  assert.deepEqual(wakeMatch("хей некс ора"), { woke: true, rest: "" });
  assert.equal(wakeMatch("next ora what's the time").woke, true);
  assert.equal(wakeMatch("кажи на нексора здрасти").woke, false, "only at the start");
  assert.equal(wakeMatch("нексорамин").woke, false, "not inside another word");
  assert.equal(wakeMatch("асистент статус", "асистент").rest, "статус", "a custom phrase");
});

test("WAV: 16 kHz mono 16-bit, resampled from 48 kHz", () => {
  const s = new Float32Array(48000).map((_, i) => Math.sin(i / 10) * 0.5);
  const w = toWav16k(s, 48000);
  const d = new DataView(w.buffer);
  assert.equal(String.fromCharCode(...w.slice(0, 4)), "RIFF");
  assert.equal(String.fromCharCode(...w.slice(8, 12)), "WAVE");
  assert.equal(d.getUint32(24, true), 16000);
  assert.equal(d.getUint16(22, true), 1);
  assert.equal(d.getUint16(34, true), 16);
  assert.equal(d.getUint32(40, true), 16000 * 2, "one second of samples");
  assert.ok(rmsOf(s) > 0.3);
});

test("speech chunks: ≤ 170 characters, at sentence ends when possible", () => {
  const t = "Първо изречение е кратко. " + "Това е едно много дълго изречение без точка, което продължава и продължава ".repeat(4) + "край. Последно!";
  const c = speechChunks(t, 170);
  assert.ok(c.every((x) => x.length <= 170), JSON.stringify(c.map((x) => x.length)));
  assert.equal(c.join(" ").replace(/\s+/g, " "), t.replace(/\s+/g, " ").trim(), "nothing lost");
  assert.equal(speechChunks("Здравей. Как си?", 170).length, 1, "short text = one chunk");
  assert.deepEqual(speechChunks("", 170), []);
});
