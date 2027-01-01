// Phase 1 — Model Shelf, receipts, privacy modes, deterministic switch commands, personality:
// every answer has a receipt with the EXACT model the provider reported; switching is a command (no AI decides);
// a paid model is never pinned or switched on by a sentence; strict-offline allows only a local model and removes
// internet tools; the personality changes only the style text.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree } from "../helpers.js";

let c, gem;
const seen = [];
before(async () => {
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const model = decodeURIComponent(req.url.match(/models\/([^:]+):generateContent/)?.[1] || "");
      const body = JSON.parse(b || "{}");
      seen.push({ model, body });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "Здравей, шефе." }] }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 120, candidatesTokenCount: 8 }, modelVersion: `${model}-001` }));
    });
  });
  c = await startServer({ env: { GEMINI_API_KEY: "AQ.test-shelf-key", NEXORA_GEMINI_URL: `http://127.0.0.1:${await listenFree(gem)}/v1beta`, NEXORA_GEMINI_MODELS: "shelf-model,second-model", NEXORA_OLLAMA_URL: "http://127.0.0.1:9", ANTHROPIC_API_KEY: "" } });
});
after(async () => {
  await c?.stop();
  gem?.close();
});
const cmd = async (text) => (await c.call("POST", "/api/ai/command", { text })).body;

test("the shelf lists every model with why it can or cannot answer; Venice is listed but off", async () => {
  const s = (await c.call("GET", "/api/ai/shelf")).body;
  assert.equal(s.privacy, "free-only", "the default without paid permission");
  assert.ok(s.shelf.some((e) => e.provider === "gemini" && e.model === "shelf-model" && e.usable));
  const claude = s.shelf.find((e) => e.provider === "anthropic");
  assert.equal(claude.usable, false);
  assert.match(claude.why, /ANTHROPIC_API_KEY/);
  assert.match(s.shelf.find((e) => e.provider === "ollama").why, /Ollama не отговаря|не е избран/);
  const venice = s.shelf.find((e) => e.provider === "venice");
  assert.equal(venice.usable, false);
  assert.match(venice.why, /изключен по подразбиране/);
});

test("every answer has a receipt with the exact model the provider reported", async () => {
  const r = await c.call("POST", "/api/network/chat/assistant", { text: "Здрасти" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const rc = (await c.call("GET", "/api/ai/receipts")).body.list.find((x) => x.kind === "agent");
  assert.ok(rc, "a receipt was written");
  assert.equal(rc.provider, "gemini");
  assert.deepEqual(rc.models, ["shelf-model-001"], "the model version the provider returned");
  assert.equal(rc.tokens_in, 120);
  assert.equal(rc.tokens_out, 8);
  assert.equal(rc.usd, 0, "free tier: no cost");
  assert.equal(rc.privacy, "free-only");
  const q = await cmd("какъв модел използваш?");
  assert.match(q.reply, /shelf-model-001/);
  const en = await cmd("which model are you using");
  assert.match(en.reply, /The last answer .* shelf-model-001/);
});

test("switching is a deterministic command: pin a model, unpin; a paid one is refused", async () => {
  let r = await cmd("използвай gemini second-model");
  assert.equal(r.command, "pin");
  let gw = (await c.call("GET", "/api/ai/gateway")).body;
  assert.deepEqual(gw.pin, { provider: "gemini", model: "gemini-second-model" });
  assert.equal(gw.gemini.chain[0], "gemini-second-model");
  r = await cmd("switch to gemini-flash-x");
  assert.equal((await c.call("GET", "/api/ai/gateway")).body.pin.model, "gemini-flash-x");
  r = await cmd("използвай claude");
  assert.equal(r.command, "pin-refused");
  assert.match(r.reply, /платен/);
  assert.equal((await c.call("GET", "/api/ai/gateway")).body.pin.provider, "gemini", "nothing changed");
  r = await cmd("автоматичен модел");
  assert.equal(r.command, "unpin");
  gw = (await c.call("GET", "/api/ai/gateway")).body;
  assert.equal(gw.pin, null);
  // a normal request that starts with "use" is not hijacked
  assert.equal((await cmd("използвай web_search за цената на златото")).command, null);
  // commands get receipts too (provider "none")
  assert.ok((await c.call("GET", "/api/ai/receipts")).body.list.some((x) => x.kind === "command" && x.provider === "none"));
});

test("privacy modes: strict-offline = only a local model and no internet tools; paid is never switched on by a sentence", async () => {
  let r = await cmd("премини в офлайн режим");
  assert.equal(r.command, "privacy-strict-offline");
  let gw = (await c.call("GET", "/api/ai/gateway")).body;
  assert.equal(gw.privacy, "strict-offline");
  assert.equal(gw.networkAllowed, false);
  assert.deepEqual(gw.order, [], "no local model configured → nobody may answer (Gemini is cloud)");
  const before = seen.length;
  const a = await c.call("POST", "/api/network/chat/assistant", { text: "Какви са новините?" });
  assert.notEqual(a.status, 200, "no cloud model answers offline");
  assert.equal(seen.length, before, "nothing was sent to the cloud model");
  r = await cmd("paid mode");
  assert.equal(r.command, "privacy-paid-refused");
  assert.equal((await c.call("GET", "/api/ai/gateway")).body.privacy, "strict-offline", "unchanged");
  r = await cmd("само безплатни");
  assert.equal(r.command, "privacy-free-only");
  gw = (await c.call("GET", "/api/ai/gateway")).body;
  assert.equal(gw.networkAllowed, true);
  assert.deepEqual(gw.order, ["gemini"]);
});

test("personality: a style command changes only the style text in the system prompt", async () => {
  const r = await cmd("стил кратък");
  assert.equal(r.command, "style-concise");
  assert.equal((await c.call("GET", "/api/ai/personality")).body.settings.style, "concise");
  await c.call("PUT", "/api/ai/personality", { address: false });
  const n = seen.length;
  await c.call("POST", "/api/network/chat/assistant", { text: "Здрасти отново" });
  const sys = seen.slice(n)[0].body.systemInstruction.parts[0].text;
  assert.match(sys, /Style: very short/);
  assert.match(sys, /never change any rule above/);
  assert.match(sys, /Do not address the founder as "шефе"/);
  assert.match(sys, /Trading rules you always follow/, "the rules are still there, before the style");
  assert.equal((await c.call("PUT", "/api/ai/personality", { style: "pirate" })).status, 400, "only known styles");
});
