// The MCP client against the official SDK's server (protocol up to 2025-11-25) and against a strict server of the
// 2026-07-28 protocol, which has no initialize and no session.
import { mockServer } from "../connection-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { z } from "zod";

const mcp = await import("../../server/mcp/client.js");
const open = [];
after(() => {
  open.forEach((s) => s.close());
  setTimeout(() => process.exit(), 200).unref();
});
const add = async (name, answer, authHeader) => {
  const s = await mockServer(answer);
  open.push(s);
  return mcp.addServer({ name, url: `${s.url}/mcp`, authHeader }).id;
};
const use = async (id, tool, args) => {
  mcp.setServerEnabled(id, true);
  mcp.setTool(id, tool, { enabled: true, mode: "auto" });
  return mcp.callMcpTool(mcp.toolName(id, tool), args);
};

test("the official SDK server: connect, list, call, and again after its session is gone", async () => {
  const sessions = new Map();
  const id = await add("Official", async (r, res) => {
    let t = sessions.get(r.headers["mcp-session-id"]);
    if (!t) {
      if (r.json.method !== "initialize") return { status: 404, jsonrpc: "2.0", id: null, error: { code: -32001, message: "Session not found" } };
      t = new StreamableHTTPServerTransport({ sessionIdGenerator: () => crypto.randomUUID(), onsessioninitialized: (sid) => sessions.set(sid, t) });
      const server = new McpServer({ name: "s", version: "1" });
      server.registerTool("add", { description: "Add", inputSchema: { a: z.number(), b: z.number() }, annotations: { readOnlyHint: true } }, async ({ a, b }) => ({ content: [{ type: "text", text: `sum ${a + b}` }] }));
      await server.connect(t);
    }
    await t.handleRequest(r.req, res, r.json);
  });
  const s = await mcp.discoverTools(id);
  assert.deepEqual(Object.keys(s.tools), ["add"]);
  assert.match((await use(id, "add", { a: 2, b: 3 })).text, /sum 5/);
  sessions.clear();
  assert.match((await mcp.callMcpTool(mcp.toolName(id, "add"), { a: 4, b: 4 })).text, /sum 8/);
  assert.equal(sessions.size, 1);
});

const V = "2026-07-28";
const modern = (r, res) => {
  const { id, method, params } = r.json, h = r.headers;
  const fail = (code, message, data) => ({ status: 400, jsonrpc: "2.0", id, error: { code, message, data } });
  if (h["mcp-protocol-version"] !== V) return fail(-32020, "missing MCP-Protocol-Version");
  const meta = params?._meta || {};
  if (meta["io.modelcontextprotocol/protocolVersion"] !== V || !meta["io.modelcontextprotocol/clientInfo"]?.name || h["mcp-method"] !== method || h["mcp-session-id"]) return fail(-32020, "header mismatch");
  const ok = (result) => ({ jsonrpc: "2.0", id, result: { resultType: "complete", ...result } });
  if (method === "server/discover") return ok({ supportedVersions: [V], capabilities: { tools: {} } });
  if (method === "tools/list") return params.cursor ? ok({ tools: [{ name: "second", inputSchema: { type: "object" } }] }) : ok({ tools: [{ name: "first", annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: { region: { type: "string", "x-mcp-header": "Region" }, q: { type: "string" } } } }], nextCursor: "2" });
  if (method === "tools/call") {
    if (h["mcp-name"] !== params.name || h["mcp-param-region"] !== `=?base64?${Buffer.from("София").toString("base64")}?=`) return fail(-32020, "header mismatch");
    // Windows line ends, a notification first, one character split between two chunks, and the stream stays open
    res.writeHead(200, { "content-type": "text/event-stream" });
    const all = Buffer.from(`: hi\r\n\r\ndata: {"jsonrpc":"2.0","method":"notifications/progress"}\r\n\r\nevent: message\r\ndata: ${JSON.stringify(ok({ content: [{ type: "text", text: `ето ${params.arguments.q}` }] }))}\r\n\r\n`);
    const cut = all.indexOf(Buffer.from("ето")) + 1;
    res.write(all.subarray(0, cut));
    setTimeout(() => res.write(all.subarray(cut)), 30);
    return undefined;
  }
  return fail(-32601, "unknown");
};
test("a 2026-07-28 server: no hello, the required headers, every page of tools, an open stream", async () => {
  const seen = [];
  const id = await add("Modern", (r, res) => (seen.push(r.headers.authorization), modern(r, res)), "bare-key-123");
  const s = await mcp.discoverTools(id);
  assert.deepEqual(Object.keys(s.tools), ["first", "second"]);
  assert.ok(seen.every((a) => a === "Bearer bare-key-123"), "a bare key becomes a Bearer header");
  const t0 = Date.now();
  assert.equal((await use(id, "first", { region: "София", q: "цена" })).text, "ето цена");
  assert.ok(Date.now() - t0 < 3000, "does not wait for the stream to end");
});
test("clear errors: wrong key, unknown version, redirect", async () => {
  await assert.rejects(mcp.discoverTools(await add("Locked", () => ({ status: 401 }))), /иска ключ/);
  await assert.rejects(mcp.discoverTools(await add("Future", (r) => ({ status: 400, jsonrpc: "2.0", id: r.json.id, error: { code: -32022, message: "Unsupported protocol version", data: { supported: ["2030-01-01"], requested: V } } }))), /поддържа само версии 2030-01-01/);
  await assert.rejects(mcp.discoverTools(await add("Moved", (r, res) => void res.writeHead(307, { location: "https://example.com" }).end())), /пренасочва/);
});
