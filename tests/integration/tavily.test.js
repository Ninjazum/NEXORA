// Tavily (the recommended search provider for AI agents): used first when a key is set, the key goes only to Tavily,
// and an exhausted plan falls back to the next provider instead of failing.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree } from "../helpers.js";

let c, tav, ddg;
const seen = [];
before(async () => {
  let n = 0;
  tav = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      seen.push({ auth: req.headers.authorization, body: JSON.parse(b) });
      if (++n > 1) {
        res.writeHead(432, { "content-type": "application/json" });
        return res.end(JSON.stringify({ detail: { error: "plan limit" } }));
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ results: [{ title: "ECB rate decision", url: "https://news.example/ecb", content: "The ECB kept rates unchanged on 4 December 2026.", published_date: "2026-12-04" }] }));
    });
  });
  ddg = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(`<a class="result__a" href="https://fallback.example/x">Fallback</a><a class="result__snippet">s</a>`);
  });
  c = await startServer({ env: { TAVILY_API_KEY: "tvly-test-key-123", NEXORA_TAVILY_URL: `http://127.0.0.1:${await listenFree(tav)}/search`, NEXORA_DDG_URL: `http://127.0.0.1:${await listenFree(ddg)}/html/`, GEMINI_API_KEY: "" } });
});
after(async () => {
  await c?.stop();
  tav?.close();
  ddg?.close();
});

test("Tavily first with its own key; an exhausted plan falls back to the next provider", async () => {
  const r = (await c.call("POST", "/api/research/search", { query: "ECB rate decision" })).body;
  assert.equal(r.provider, "tavily", JSON.stringify(r));
  assert.equal(r.results[0].published, "2026-12-04");
  assert.equal(r.results[0].domain, "news.example");
  assert.equal(seen[0].auth, "Bearer tvly-test-key-123");
  assert.equal(seen[0].body.query, "ECB rate decision");
  const f = (await c.call("POST", "/api/research/search", { query: "second search" })).body;
  assert.equal(f.provider, "duckduckgo", JSON.stringify(f));
  assert.match(f.tried[0], /Tavily: лимитът на плана е изчерпан/);
  assert.equal((await c.call("GET", "/api/research")).body.status.tavilyKey, true);
});
