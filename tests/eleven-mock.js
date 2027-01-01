// Mock of the ElevenLabs API: subscription, models, voices and text-to-speech (returns a real, playable WAV tone).
import http from "node:http";
import { listenFree } from "./helpers.js";

export const EL_KEY = "sk_test_0123456789abcdef0123456789abcdef";

/** A short decodable audio clip: a soft two-tone "voice" whose length follows the text. */
export function wav(seconds = 0.6, freq = 180) {
  const rate = 22050, n = Math.floor(rate * seconds);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0); buf.writeUInt32LE(36 + n * 2, 4); buf.write("WAVE", 8); buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(1, 22); buf.writeUInt32LE(rate, 24); buf.writeUInt32LE(rate * 2, 28); buf.writeUInt16LE(2, 32); buf.writeUInt16LE(16, 34);
  buf.write("data", 36); buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const env = Math.min(1, i / 800, (n - i) / 800) * (0.55 + 0.45 * Math.sin((i / rate) * 2 * Math.PI * 4));
    const v = env * (Math.sin((i / rate) * 2 * Math.PI * freq) * 0.6 + Math.sin((i / rate) * 2 * Math.PI * freq * 2.01) * 0.25) * 0.5;
    buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
  }
  return buf;
}

export async function startElevenMock() {
  const seen = { tts: [] };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const json = (code, body) => {
        res.writeHead(code, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.headers["xi-api-key"] !== EL_KEY) return json(401, { detail: { status: "invalid_api_key", message: "Invalid API key" } });
      const u = new URL(req.url, "http://x");
      if (u.pathname === "/v1/user/subscription") return json(200, { tier: "starter", character_count: 1200, character_limit: 30000, next_character_count_reset_unix: Math.floor(Date.now() / 1000) + 86400 * 20 });
      if (u.pathname === "/v1/models")
        return json(200, [
          { model_id: "eleven_flash_v2_5", name: "Eleven Flash v2.5", can_do_text_to_speech: true, languages: [{ language_id: "en", name: "English" }, { language_id: "bg", name: "Bulgarian" }] },
          { model_id: "eleven_english_sts_v2", name: "English STS", can_do_text_to_speech: false, languages: [{ language_id: "en", name: "English" }] },
          { model_id: "eleven_monolingual_v1", name: "English v1", can_do_text_to_speech: true, languages: [{ language_id: "en", name: "English" }] },
          { model_id: "eleven_multilingual_v2", name: "Eleven Multilingual v2", can_do_text_to_speech: true, languages: [{ language_id: "bg", name: "Bulgarian" }] },
        ]);
      if (u.pathname === "/v1/voices")
        return json(200, { voices: [
          { voice_id: "v_rachel", name: "Rachel", category: "premade", labels: { accent: "american", gender: "female", age: "young", description: "calm" } },
          { voice_id: "v_george", name: "George", category: "premade", labels: { accent: "british", gender: "male", age: "middle aged", description: "warm", use_case: "narration" } },
          { voice_id: "v_daniel", name: "Daniel", category: "premade", labels: { accent: "british", gender: "male", age: "middle aged", description: "deep", use_case: "news" } },
        ] });
      const m = u.pathname.match(/^\/v1\/text-to-speech\/([\w-]+)$/);
      if (m && req.method === "POST") {
        const body = JSON.parse(b);
        seen.tts.push({ voice: m[1], ...body, format: u.searchParams.get("output_format") });
        res.writeHead(200, { "content-type": "audio/mpeg" });
        return res.end(wav(Math.min(6, 0.25 + body.text.length * 0.045), m[1] === "v_daniel" ? 150 : 190));
      }
      json(404, { detail: "not found" });
    });
  });
  const port = await listenFree(server);
  return { url: `http://127.0.0.1:${port}`, seen, close: () => server.close() };
}
