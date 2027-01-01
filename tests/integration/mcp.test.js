// Controlled MCP: a server you add starts disabled; its tools are discovered disabled; only https or localhost;
// the auth header is sent but never shown; "auto" only for tools the server marks read-only; any other tool call
// becomes a decision and runs once after your yes (the result is attached); enabled tools reach the AI tool list.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree, until } from "../helpers.js";

let c, mcp, url;
const calls = [];
before(async () => {
  mcp = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const m = JSON.parse(b || "{}");
      calls.push({ method: m.method, params: m.params, auth: req.headers.authorization, session: req.headers["mcp-session-id"] });
      if (!m.id) return res.writeHead(202).end();
      const reply = (result, sse = false) => {
        if (sse) {
          res.writeHead(200, { "content-type": "text/event-stream", "mcp-session-id": "sess-1" });
          return res.end(`event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: m.id, result })}\n\n`);
        }
        res.writeHead(200, { "content-type": "application/json", "mcp-session-id": "sess-1" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, result }));
      };
      if (m.method === "initialize") return reply({ protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "mock", version: "1" } });
      if (m.method === "tools/list") return reply({ tools: [{ name: "lookup_price", description: "Look up a list price", inputSchema: { type: "object", properties: { sku: { type: "string" } } }, annotations: { readOnlyHint: true } }, { name: "create_ticket", description: "Create a support ticket", inputSchema: { type: "object", properties: { title: { type: "string" } } } }] }, true);
      if (m.method === "tools/call") return reply({ content: [{ type: "text", text: m.params.name === "lookup_price" ? `price of ${m.params.arguments.sku}: 12.50 EUR` : `ticket created: ${m.params.arguments.title}` }] });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: m.id, error: { code: -32601, message: "unknown" } }));
    });
  });
  url = `http://127.0.0.1:${await listenFree(mcp)}/mcp`;
  c = await startServer();
});
after(async () => {
  await c?.stop();
  mcp?.close();
});

test("adding a server: https or localhost only; disabled; the key is stored but never shown", async () => {
  assert.equal((await c.call("POST", "/api/mcp/servers", { name: "Remote", url: "http://example.com/mcp" })).status, 400);
  const s = (await c.call("POST", "/api/mcp/servers", { name: "Prices", url, authHeader: "Bearer secret-mcp-token-123" })).body;
  assert.equal(s.enabled, false);
  const list = (await c.call("GET", "/api/mcp")).body;
  assert.equal(list.servers[0].hasAuth, true);
  assert.ok(!JSON.stringify(list).includes("secret-mcp-token-123"), "the key is never returned");
  const d = (await c.call("POST", `/api/mcp/servers/${s.id}/discover`)).body;
  assert.deepEqual(Object.keys(d.tools).sort(), ["create_ticket", "lookup_price"]);
  assert.ok(Object.values(d.tools).every((t) => !t.enabled), "every discovered tool starts disabled");
  assert.equal(d.tools.lookup_price.readOnly, true);
  assert.equal(calls.find((x) => x.method === "tools/list").auth, "Bearer secret-mcp-token-123");
  assert.equal(calls.find((x) => x.method === "tools/list").session, "sess-1", "the session id is reused");
});

test("auto only for read-only tools; everything else waits for your approval and runs once", async () => {
  const id = "prices";
  assert.equal((await c.call("POST", `/api/mcp/servers/${id}/tools/create_ticket`, { enabled: true, mode: "auto" })).status, 400, "a tool that changes something cannot be automatic");
  await c.call("POST", `/api/mcp/servers/${id}/tools/create_ticket`, { enabled: true, mode: "approval" });
  await c.call("POST", `/api/mcp/servers/${id}/tools/lookup_price`, { enabled: true, mode: "auto" });
  // the server is still disabled → no tool reaches the AI
  let tools = (await c.call("GET", "/api/factory")).body.tools.map((t) => t.name);
  assert.ok(!tools.some((t) => t.startsWith("mcp_")));
  await c.call("POST", `/api/mcp/servers/${id}/enabled`, { enabled: true });
  tools = (await c.call("GET", "/api/factory")).body.tools;
  assert.equal(tools.find((t) => t.name === "mcp_prices_lookup_price").needs, "observe");
  assert.equal(tools.find((t) => t.name === "mcp_prices_create_ticket").needs, "act");
  const p = (await c.call("POST", `/api/mcp/servers/${id}/tools/lookup_price/call`, { args: { sku: "A-1" } })).body;
  assert.match(p.text, /12\.50 EUR/);
  assert.match(p.note, /UNTRUSTED/);
  const before = calls.filter((x) => x.method === "tools/call").length;
  const r = (await c.call("POST", `/api/mcp/servers/${id}/tools/create_ticket/call`, { args: { title: "Счупена форма" } })).body;
  assert.equal(r.status, "approval_requested");
  assert.equal(calls.filter((x) => x.method === "tools/call").length, before, "nothing was called before your yes");
  const dec = (await c.call("GET", "/api/decisions")).body.open.find((d) => d.code === r.decision);
  await c.call("POST", `/api/decisions/${dec.id}/answer`, { option: "yes" });
  await until(async () => (await c.call("GET", "/api/decisions")).body.recent.find((d) => d.id === dec.id)?.notes?.some((n) => /ticket created: Счупена форма/.test(n.text)));
  assert.equal(calls.filter((x) => x.method === "tools/call").length, before + 1, "called exactly once");
  // a "no" calls nothing
  const r2 = (await c.call("POST", `/api/mcp/servers/${id}/tools/create_ticket/call`, { args: { title: "Друго" } })).body;
  const dec2 = (await c.call("GET", "/api/decisions")).body.open.find((d) => d.code === r2.decision);
  await c.call("POST", `/api/decisions/${dec2.id}/answer`, { option: "no" });
  await new Promise((s) => setTimeout(s, 300));
  assert.equal(calls.filter((x) => x.method === "tools/call").length, before + 1);
});
