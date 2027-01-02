// AI Gateway: a zero money budget does not stop free Gemini; with paid providers forbidden Claude is never called,
// not even when the free quota runs out (the work waits instead); a per-day 429 is learned from Google's answer;
// a provider that fails AFTER a tool changed something is not replaced by another one (no duplicate action).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree } from "../helpers.js";

let c, gem, claude, ollama;
const seen = { claude: 0, gemini: [], ollama: 0 };
const state = { mode: "ok" }; // ok | quota | tool-then-fail
const GKEY = "AQ.test-gemini-key-123456";

before(async () => {
  claude = http.createServer((req, res) => {
    seen.claude++;
    res.writeHead(500, { "content-type": "application/json" });
    res.end(JSON.stringify({ type: "error", error: { type: "api_error", message: "must not be called" } }));
  });
  ollama = http.createServer((req, res) => {
    seen.ollama++;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ message: { role: "assistant", content: "ollama answered" } }));
  });
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const model = decodeURIComponent(req.url.match(/models\/([^:?]+):generateContent/)?.[1] || "");
      res.setHeader("content-type", "application/json");
      if (!model) return res.end(JSON.stringify({ models: [] })); // model list
      const body = JSON.parse(b || "{}");
      seen.gemini.push({ model, body });
      const ok = (parts) => res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }, modelVersion: model }));
      if (state.mode === "quota") {
        res.statusCode = 429;
        return res.end(JSON.stringify({ error: { code: 429, message: "You exceeded your current quota", status: "RESOURCE_EXHAUSTED", details: [{ "@type": "type.googleapis.com/google.rpc.QuotaFailure", violations: [{ quotaId: "GenerateRequestsPerDayPerProjectPerModel-FreeTier" }] }, { "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "30s" }] } }));
      }
      if (state.mode === "tool-then-fail") {
        const hasResult = body.contents.some((m) => m.parts.some((p) => p.functionResponse));
        if (!hasResult) return ok([{ functionCall: { name: "tasks_add", args: { title: "Обади се на доставчика" }, id: "c1" } }]);
        res.statusCode = 503;
        return res.end(JSON.stringify({ error: { code: 503, message: "overloaded" } }));
      }
      ok([{ text: "Gemini answered" }]);
    });
  });
  const cp = await listenFree(claude), gp = await listenFree(gem), op = await listenFree(ollama);
  c = await startServer({ env: { ANTHROPIC_API_KEY: "sk-ant-test-paid-0000000000000000", ANTHROPIC_BASE_URL: `http://127.0.0.1:${cp}`, GEMINI_API_KEY: GKEY, NEXORA_GEMINI_URL: `http://127.0.0.1:${gp}/v1beta`, NEXORA_GEMINI_MODELS: "m-a,m-b", NEXORA_OLLAMA_URL: `http://127.0.0.1:${op}` } });
});
after(async () => {
  await c.stop();
  gem.close();
  claude.close();
  ollama.close();
});

const chat = (text) => c.call("POST", "/api/network/chat/assistant", { text });

test("money budget 0 + Gemini-only: the free provider still works, Claude is never called", async () => {
  await c.call("PUT", "/api/autopilot", { budgets: { ai_usd: { daily: 0, monthly: 0 } } });
  const g = await c.call("PUT", "/api/ai/gateway", { mode: "gemini-only", allowPaid: false });
  assert.deepEqual(g.body.order, ["gemini"]);
  const r = await chat("Здрасти");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.answer, /Gemini answered/);
  assert.equal(seen.claude, 0);
});

test("free quota exhausted: the per-day limit is learned, no paid fallback, a clear 'wait' message", async () => {
  state.mode = "quota";
  await c.call("PUT", "/api/ai/gateway", { mode: "auto", allowPaid: false }); // auto, but paid forbidden
  const r = await chat("Колко поръчки имам?");
  assert.equal(r.status, 400);
  assert.match(r.body.error, /квота/i);
  assert.equal(seen.claude, 0, "Claude is paid and forbidden — never used as a silent fallback");
  const st = (await c.call("GET", "/api/ai/gateway")).body;
  for (const m of st.gemini.models) {
    assert.equal(m.ready, false);
    assert.match(m.cooldown.why, /дневната безплатна квота/);
    // compared as a clock time: in the last hour before midnight the wait itself is short
    assert.match(new Date(m.cooldown.until).toLocaleTimeString("en-GB", { timeZone: "America/Los_Angeles" }), /^00:0/, "until midnight Pacific, not 30 s");
    assert.ok(m.cooldown.until > Date.now());
  }
  assert.equal(st.available, false);
  assert.match(st.why, /квотата на Gemini е изчерпана/);
});

test("a provider failing AFTER a tool ran is not replaced: the task exists once", async () => {
  // fresh models (the old ones are cooling down) and a local fallback that must NOT be used
  await c.call("PUT", "/api/ai/gateway", { mode: "gemini-first", allowPaid: false, geminiModels: ["m-c", "m-d"], ollamaModel: "local-test" });
  state.mode = "tool-then-fail";
  const r = await chat("Създай задача да се обадя на доставчика.");
  assert.equal(r.status, 400);
  assert.match(r.body.error, /СЛЕД изпълнено действие/);
  assert.equal(seen.ollama, 0, "the local model did not repeat the turn");
  const tasks = (await c.call("GET", "/api/tasks")).body;
  const list = (tasks.tasks || tasks).filter((t) => /Обади се на доставчика/.test(t.title));
  assert.equal(list.length, 1, "exactly one task");
});

test("without a tool, the next free provider (local Ollama) takes over", async () => {
  state.mode = "quota";
  const r = await chat("Здравей");
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.match(r.body.answer, /ollama answered/);
  assert.equal(seen.claude, 0);
});
