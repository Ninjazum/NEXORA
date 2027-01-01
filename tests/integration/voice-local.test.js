// Phase 3 — local AI and voice on the server: the hardware probe and model advice; speech-to-text through a local
// whisper.cpp (a stand-in script here) — WAV only, size-limited, the temp audio deleted, works in strict-offline;
// Piper text-to-speech cached; mute by command blocks speech; ElevenLabs is refused in strict-offline.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startServer, tempDir } from "../helpers.js";

let c, dir;
const wav = (seconds = 1) => {
  const n = 16000 * seconds;
  const b = Buffer.alloc(44 + n * 2);
  b.write("RIFF", 0);
  b.writeUInt32LE(36 + n * 2, 4);
  b.write("WAVEfmt ", 8);
  b.writeUInt32LE(16, 16);
  b.writeUInt16LE(1, 20);
  b.writeUInt16LE(1, 22);
  b.writeUInt32LE(16000, 24);
  b.writeUInt32LE(32000, 28);
  b.writeUInt16LE(2, 32);
  b.writeUInt16LE(16, 34);
  b.write("data", 36);
  b.writeUInt32LE(n * 2, 40);
  return b;
};
before(async () => {
  dir = tempDir("nexora-voice-");
  // stand-in for whisper-cli: checks the arguments like whisper.cpp would and writes <out>.txt
  fs.writeFileSync(path.join(dir, "whisper.mjs"), `import fs from "node:fs";
const a = process.argv.slice(2); const get = (k) => a[a.indexOf(k) + 1];
const f = fs.readFileSync(get("-f"));
if (f.subarray(0, 4).toString() !== "RIFF") { console.error("bad wav"); process.exit(3); }
fs.writeFileSync(get("-of") + ".txt", get("-l") === "bg" ? " Нексора, колко е часът?\\n" : " hello\\n");
fs.writeFileSync(${JSON.stringify(path.join(dir, "seen.txt"))}, get("-f"));`);
  fs.writeFileSync(path.join(dir, "model.bin"), "ggml");
  // stand-in for piper: reads text on stdin, writes a WAV
  fs.writeFileSync(path.join(dir, "piper.mjs"), `import fs from "node:fs";
let t = ""; process.stdin.on("data", (d) => (t += d)); process.stdin.on("end", () => {
  const a = process.argv.slice(2); const out = a[a.indexOf("--output_file") + 1];
  const b = Buffer.alloc(44 + 32); b.write("RIFF", 0); b.write("WAVE", 8); fs.writeFileSync(out, b);
  fs.appendFileSync(${JSON.stringify(path.join(dir, "spoken.txt"))}, t + "\\n");
});`);
  fs.writeFileSync(path.join(dir, "voice.onnx"), "onnx");
  c = await startServer({ env: { NEXORA_WHISPER_CPP: path.join(dir, "whisper.mjs"), NEXORA_WHISPER_MODEL: path.join(dir, "model.bin"), NEXORA_PIPER: path.join(dir, "piper.mjs"), NEXORA_PIPER_VOICE: path.join(dir, "voice.onnx"), GEMINI_API_KEY: "" } });
});
after(async () => c?.stop());
const stt = (body, type = "audio/wav") => fetch(`${c.base}/api/voice/stt`, { method: "POST", headers: { cookie: c.cookie, "x-nexora": "1", "content-type": type }, body });

test("hardware probe and model advice", async () => {
  const s = (await c.call("GET", "/api/voice/local")).body;
  assert.ok(s.hardware.ramGb > 0 && s.hardware.cores > 0);
  assert.match(s.recommend.llm.install, /^ollama pull qwen3:/);
  assert.ok(["base", "small", "large-v3-turbo"].includes(s.recommend.whisper.model));
  assert.deepEqual([s.stt.ready, s.stt.engine], [true, "whisper.cpp"]);
  assert.equal(s.piper.ready, true);
  assert.deepEqual(s.settings.vad, { minSpeechMs: 300, endSilenceMs: 700, bargeInMs: 900, sensitivity: 3 });
  assert.equal(s.settings.chunkChars, 170);
});

test("local speech-to-text: WAV only, size-limited, the audio is not kept; works in strict-offline", async () => {
  await c.call("POST", "/api/ai/command", { text: "офлайн режим" });
  const r = await stt(wav(1));
  const j = await r.json();
  assert.equal(r.status, 200, JSON.stringify(j));
  assert.equal(j.text, "Нексора, колко е часът?");
  assert.equal(j.engine, "whisper.cpp");
  assert.equal(j.language, "bg");
  const used = fs.readFileSync(path.join(dir, "seen.txt"), "utf8");
  assert.ok(used.startsWith(os.tmpdir()), "processed in a temp folder");
  assert.equal(fs.existsSync(used), false, "the audio file was deleted");
  assert.equal((await stt(Buffer.from("not audio at all"))).status, 400);
  assert.equal((await stt(Buffer.alloc(13 * 1048576, 1))).status, 413);
  const el = await c.call("POST", "/api/voice/tts", { text: "Здравей" });
  assert.equal(el.status, 409);
  assert.match(el.body.error, /строго офлайн/, "the cloud voice is refused offline");
  assert.equal((await fetch(`${c.base}/api/voice/stt`, { method: "POST", headers: { "content-type": "audio/wav" }, body: wav(1) })).status, 401, "owner only");
  await c.call("POST", "/api/ai/command", { text: "само безплатни" });
});

test("Piper speaks locally and caches; mute by command blocks it; ElevenLabs refused offline", async () => {
  const say = () => fetch(`${c.base}/api/voice/tts-local`, { method: "POST", headers: { cookie: c.cookie, "x-nexora": "1", "content-type": "application/json" }, body: JSON.stringify({ text: "Добро утро, шефе." }) });
  let r = await say();
  assert.equal(r.status, 200);
  assert.equal(r.headers.get("content-type"), "audio/wav");
  assert.equal(r.headers.get("x-nexora-cached"), "0");
  r = await say();
  assert.equal(r.headers.get("x-nexora-cached"), "1", "the same sentence comes from the cache");
  assert.equal(fs.readFileSync(path.join(dir, "spoken.txt"), "utf8").trim(), "Добро утро, шефе.", "synthesised once");
  assert.equal((await c.call("POST", "/api/ai/command", { text: "тихо" })).body.command, "mute");
  assert.equal((await say()).status, 409);
  assert.equal((await c.call("GET", "/api/voice/local?light=1")).body.settings.mute, true);
  assert.equal((await c.call("POST", "/api/ai/command", { text: "говори пак" })).body.command, "unmute");
  assert.equal((await say()).status, 200);
  assert.equal((await c.call("PUT", "/api/voice/studio", { vad: { endSilenceMs: 50 } })).status, 400, "VAD limits are checked");
  assert.equal((await c.call("PUT", "/api/voice/studio", { chunkChars: 200, wakeWord: true })).body.chunkChars, 200);
});
