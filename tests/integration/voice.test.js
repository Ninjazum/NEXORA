// Jarvis voice: ElevenLabs key stays on the server (encrypted), Bulgarian-capable model chosen, cache, monthly cap.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer } from "../helpers.js";
import { startElevenMock, EL_KEY } from "../eleven-mock.js";

let c, el;
before(async () => {
  el = await startElevenMock();
  c = await startServer({ env: { NEXORA_ELEVENLABS_MOCK: el.url } });
});
after(async () => {
  await c.stop();
  el.close();
});

const tts = (text, extra = {}) => fetch(`${c.base}/api/voice/tts`, { method: "POST", headers: { "content-type": "application/json", "x-nexora": "1", cookie: c.cookie }, body: JSON.stringify({ text, ...extra }) });

test("connect: wrong key refused; right key stored encrypted, a Bulgarian model preselected", async () => {
  const bad = await c.call("POST", "/api/voice/connect", { apiKey: "sk_wrong_wrong_wrong_wrong_wrong" });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /Invalid API key/);
  const ok = await c.call("POST", "/api/voice/connect", { apiKey: EL_KEY });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.models[0].bulgarian, true);
  assert.ok(!ok.body.models.some((m) => m.id === "eleven_english_sts_v2"), "speech-to-speech models are not offered");
  assert.ok(!fs.readFileSync(path.join(c.dir, "voice-secrets.json"), "utf8").includes(EL_KEY), "the key is encrypted on disk");
});

test("status: voices with British calm male voices first; the key never leaves the server", async () => {
  const s = (await c.call("GET", "/api/voice")).body;
  assert.equal(s.connected, true);
  assert.ok(["eleven_multilingual_v2", "eleven_flash_v2_5"].includes(s.settings.modelId));
  assert.deepEqual(s.voices.slice(0, 2).map((v) => v.jarvis), [true, true]);
  assert.equal(s.plan.tier, "starter");
  assert.ok(!JSON.stringify(s).includes(EL_KEY));
});

test("speech: needs a voice; then audio, cache on repeat, usage counted once", async () => {
  assert.equal((await tts("Здравей, шефе.")).status, 409, "no voice chosen yet");
  await c.call("PUT", "/api/voice/settings", { voiceId: "v_george", voiceName: "George" });
  const r1 = await tts("Здравей, шефе.");
  assert.equal(r1.status, 200);
  assert.equal(r1.headers.get("content-type"), "audio/mpeg");
  assert.equal(r1.headers.get("x-nexora-cached"), "0");
  assert.ok((await r1.arrayBuffer()).byteLength > 1000);
  const r2 = await tts("Здравей, шефе.");
  assert.equal(r2.headers.get("x-nexora-cached"), "1");
  assert.equal(el.seen.tts.length, 1, "the same sentence is not paid twice");
  assert.equal(el.seen.tts[0].model_id, (await c.call("GET", "/api/voice?light=1")).body.settings.modelId);
  assert.equal(el.seen.tts[0].format, "mp3_44100_128");
  const u = (await c.call("GET", "/api/voice?light=1")).body.usage;
  assert.equal(u.chars, "Здравей, шефе.".length);
  assert.equal(u.cached, "Здравей, шефе.".length);
});

test("preview with another voice; long text is cut to one request size", async () => {
  await tts("Тест на гласа.", { voiceId: "v_daniel" });
  assert.equal(el.seen.tts.at(-1).voice, "v_daniel");
  await tts("а".repeat(2000));
  assert.equal(el.seen.tts.at(-1).text.length, 600);
});

test("monthly cap in NEXORA", async () => {
  await c.call("PUT", "/api/voice/settings", { monthlyCharCap: 650 }); // 628 used so far + 43 new > 650
  const r = await tts("Още едно ново изречение, което няма в кеша.");
  assert.equal(r.status, 429);
  assert.equal((await r.json()).cap, true);
});

test("protected: no session or no CSRF header → refused", async () => {
  assert.equal((await fetch(`${c.base}/api/voice/tts`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  assert.equal((await fetch(`${c.base}/api/voice/tts`, { method: "POST", headers: { "content-type": "application/json", cookie: c.cookie }, body: "{}" })).status, 403);
});
