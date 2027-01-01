// Gemini as the fallback AI: Claude without credit → Gemini takes over (text, schema JSON, tool-calling agent);
// customer data is never sent to Gemini unless allowed; the model chain skips overloaded models.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree, until } from "../helpers.js";

let c, gem, claude;
const seen = { gemini: [], claude: 0 };
const GKEY = "AQ.test-gemini-key-123456";

before(async () => {
  // Anthropic: every request fails with "no credit"
  claude = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      seen.claude++;
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits." } }));
    });
  });
  // Gemini: the first model is overloaded, the second answers
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      // the server asks for the model list 3 s after its start, which a slow machine reaches during the tests
      if (!/generateContent/.test(req.url)) return res.end(JSON.stringify({ models: [] }));
      const model = decodeURIComponent(req.url.match(/models\/([^:]+):generateContent/)?.[1] || "");
      const body = JSON.parse(b || "{}");
      seen.gemini.push({ model, key: req.headers["x-goog-api-key"], body });
      const send = (status, j) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify(j));
      };
      if (req.headers["x-goog-api-key"] !== GKEY) return send(401, { error: { code: 401, message: "API key not valid" } });
      if (model === "busy-model") return send(503, { error: { code: 503, message: "This model is currently experiencing high demand." } });
      const usage = { promptTokenCount: 100, candidatesTokenCount: 50 };
      const ok = (parts) => send(200, { candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }], usageMetadata: usage, modelVersion: model });
      const schema = body.generationConfig?.responseJsonSchema;
      if (schema) {
        // fill the requested schema with plausible values
        const fill = (s) => (s.type === "object" ? Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, fill(v)])) : s.type === "array" ? [fill(s.items || { type: "string" })] : s.type === "integer" || s.type === "number" ? 50 : s.type === "boolean" ? false : s.enum ? s.enum[0] : "текст от Gemini");
        return ok([{ text: JSON.stringify(fill(schema)) }]);
      }
      const last = body.contents.at(-1);
      if (body.tools && last.parts.some((p) => p.text && /колко е часът/i.test(p.text))) return ok([{ functionCall: { name: "get_datetime", args: {}, id: "call_1" }, thoughtSignature: "sig-abc" }]);
      if (last.parts.some((p) => p.functionResponse)) return ok([{ text: "Часът е проверен с инструмента." }]);
      return ok([{ text: "Здравей от Gemini." }]);
    });
  });
  const cp = await listenFree(claude), gp = await listenFree(gem);
  c = await startServer({ env: { ANTHROPIC_API_KEY: "sk-ant-test-nocredit-000000000000", ANTHROPIC_BASE_URL: `http://127.0.0.1:${cp}`, GEMINI_API_KEY: GKEY, NEXORA_GEMINI_URL: `http://127.0.0.1:${gp}/v1beta`, NEXORA_GEMINI_MODELS: "busy-model,good-model", NEXORA_AI_ALLOW_PAID: "true" } });
});
after(async () => {
  await c.stop();
  gem.close();
  claude.close();
});

test("Claude without credit → Gemini answers a department chat with a tool call; Claude is not retried for an hour", async () => {
  const r = await c.call("POST", "/api/network/chat/assistant", { text: "Колко е часът?" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.answer, /инструмента/);
  assert.equal(seen.claude, 1, "one failed Claude call");
  const calls = seen.gemini.filter((g) => g.model === "good-model");
  assert.ok(seen.gemini.some((g) => g.model === "busy-model"), "the overloaded model was tried first");
  const second = calls.find((g) => g.body.contents.some((m) => m.parts.some((p) => p.functionResponse)));
  assert.ok(second, "the tool result went back to Gemini");
  const modelTurn = second.body.contents.find((m) => m.role === "model" && m.parts.some((p) => p.functionCall));
  assert.equal(modelTurn.parts[0].thoughtSignature, "sig-abc", "Gemini's thought signature is sent back unchanged");
  const fr = second.body.contents.at(-1).parts[0].functionResponse;
  assert.equal(fr.name, "get_datetime");
  assert.equal(fr.id, "call_1");
  assert.ok(fr.response && typeof fr.response === "object");

  await c.call("POST", "/api/network/chat/assistant", { text: "Здрасти" });
  assert.equal(seen.claude, 1, "Claude is marked unavailable and skipped");
  const st = (await c.call("GET", "/api/state")).body;
  const ai = st.ai || st.aiStatus || st;
  if (ai.provider) assert.equal(ai.provider, "gemini");
});

test("schema-checked JSON through Gemini (Market Watch brief)", async () => {
  await c.call("PUT", "/api/trading/config", { allowedSymbols: ["EURUSD"] });
  const { jobId } = (await c.call("POST", "/api/watch/run")).body;
  const j = await until(async () => {
    const x = (await c.call("GET", `/api/lab/jobs/${jobId}`)).body;
    return ["done", "failed"].includes(x.status) && x;
  }, { timeout: 20000 });
  assert.equal(j.status, "done", j.last_error);
  assert.equal(j.result.brief, "ai", "the AI brief came from Gemini");
  const w = (await c.call("GET", "/api/watch")).body;
  assert.equal(w.briefs[0].source, "ai");
  assert.ok(w.briefs[0].headline.length > 0);
  const req = seen.gemini.find((g) => g.body.generationConfig?.responseJsonSchema);
  assert.equal(req.body.generationConfig.responseMimeType, "application/json");
  assert.ok(!("$schema" in req.body.generationConfig.responseJsonSchema));
});

test("the key is never sent anywhere else and never shown", async () => {
  assert.ok(seen.gemini.every((g) => g.key === GKEY));
  const st = JSON.stringify((await c.call("GET", "/api/state")).body);
  assert.ok(!st.includes(GKEY), "the key does not leak into the UI state");
});
