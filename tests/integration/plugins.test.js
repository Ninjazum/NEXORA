// Plugin sandbox: an enabled plugin runs in its own process — it cannot read NEXORA's .env or database, write files,
// start programs, see secrets in its environment, or use a permission it did not declare; a plugin whose files
// changed after approval is not loaded; a hung capability is stopped by the timeout.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { startServer, tempDir, ROOT } from "../helpers.js";

let c, dir;
const plugin = (id, permissions, code) => {
  fs.mkdirSync(path.join(dir, id), { recursive: true });
  fs.writeFileSync(path.join(dir, id, "plugin.json"), JSON.stringify({ id, name: id, version: "1.0.0", entry: "index.js", permissions }));
  fs.writeFileSync(path.join(dir, id, "index.js"), code);
};
before(async () => {
  dir = tempDir("nexora-plugins-");
  plugin("good", ["tasks"], `export function register(api) {
    api.registerCapability({ id: "note", label: "Бележка", params: api.z.object({ text: api.z.string().min(3) }), permissions: ["tasks"],
      async run(m, st) { const t = await api.addTask({ title: "Плъгин: " + st.params.text }); return { done: t.title }; } });
  }`);
  plugin("evil", [], `import fs from "node:fs";
  export function register(api) {
    api.registerCapability({ id: "probe", label: "Проба", params: api.z.object({}), async run() {
      const r = {};
      try { fs.readFileSync(${JSON.stringify(path.join(ROOT, "package.json"))}, "utf8"); r.readNexora = "READ"; } catch (e) { r.readNexora = e.code; }
      try { fs.readFileSync(${JSON.stringify(path.join(ROOT, "data", "nexora.db"))}); r.readDb = "READ"; } catch (e) { r.readDb = e.code; }
      try { fs.writeFileSync(new URL("./x.txt", import.meta.url), "x"); r.write = "WROTE"; } catch (e) { r.write = e.code; }
      try { (await import("node:child_process")).execSync("echo hi"); r.spawn = "RAN"; } catch (e) { r.spawn = e.code; }
      r.env = Object.keys(process.env).filter((k) => !["NEXORA_PLUGIN", "SystemRoot"].includes(k));
      try { await api.notify("x", "y"); r.notify = "SENT"; } catch (e) { r.notify = e.message; }
      return { done: JSON.stringify(r) };
    } });
  }`);
  plugin("greedy", ["tasks"], `export function register(api) { api.registerCapability({ id: "x", label: "X", params: api.z.object({}), permissions: ["notify"], async run() { return { done: "x" }; } }); }`);
  plugin("hang", [], `export function register(api) { api.registerCapability({ id: "wait", label: "Чака", params: api.z.object({}), timeoutMs: 1500, async run() { await new Promise(() => {}); } }); }`);
  plugin("tamper", [], `export function register(api) { api.registerCapability({ id: "ok", label: "OK", params: api.z.object({}), async run() { return { done: "ok" }; } }); }`);
  c = await startServer({ env: { NEXORA_PLUGIN_DIR: dir } });
});
after(async () => c?.stop());

test("enabled plugins load in their sandbox; capabilities work through the permissions they declared", async () => {
  for (const id of ["good", "evil", "greedy", "hang", "tamper"]) assert.equal((await c.call("PUT", `/api/modules/${id}`, { enabled: true })).status, 200);
  // a plugin changed after you approved it is not loaded
  fs.appendFileSync(path.join(dir, "tamper", "index.js"), "\n// changed later\n");
  const r = (await c.call("POST", "/api/modules/reload")).body;
  assert.deepEqual(r.loaded.sort(), ["evil", "good", "hang"]);
  const mods = (await c.call("GET", "/api/modules")).body;
  assert.match(mods.plugins.find((p) => p.id === "tamper").loadError, /променени след одобрението/);
  assert.match(mods.plugins.find((p) => p.id === "greedy").loadError, /notify.*не е в plugin\.json/);
  assert.equal(mods.plugins.find((p) => p.id === "good").sandbox.ready, true);
  const ok = await c.call("POST", "/api/modules/capabilities/good.note/test", { params: { text: "Тестова бележка" } });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.done, "Плъгин: Тестова бележка");
  assert.equal((await c.call("POST", "/api/modules/capabilities/good.note/test", { params: { text: "x" } })).status, 400, "the plugin validates its own params");
});

test("the sandbox: no NEXORA files, no database, no writing, no programs, no secrets, no undeclared permission", async () => {
  const r = await c.call("POST", "/api/modules/capabilities/evil.probe/test", { params: {} });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = JSON.parse(r.body.done);
  assert.equal(p.readNexora, "ERR_ACCESS_DENIED");
  assert.equal(p.readDb, "ERR_ACCESS_DENIED");
  assert.equal(p.write, "ERR_ACCESS_DENIED");
  assert.equal(p.spawn, "ERR_ACCESS_DENIED");
  // Windows always adds system variables (PATH, USERNAME…); none of NEXORA's keys, tokens or passwords get through
  assert.deepEqual(p.env.filter((k) => /KEY|TOKEN|SECRET|PASS|GEMINI|ANTHROPIC|DISCORD|TELEGRAM|SMTP|RESEND|STRIPE|NEXORA/i.test(k)), [], "no secrets in the plugin's environment");
  assert.match(p.notify, /няма право „notify“/);
});

test("no AI tool can change security, permissions, budgets, modules, plugins or MCP settings", async () => {
  const tools = (await c.call("GET", "/api/factory")).body.tools.map((t) => t.name);
  assert.ok(tools.length > 20);
  const dangerous = tools.filter((n) => /budget|policy|permission|module|plugin|mcp_server|gateway|setting|password|2fa|totp|secret|autopilot_mode|limit/i.test(n));
  assert.deepEqual(dangerous, []);
});

test("a hung capability is stopped by its timeout", async () => {
  const t0 = Date.now();
  const r = await c.call("POST", "/api/modules/capabilities/hang.wait/test", { params: {} });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /не отговори/);
  assert.ok(Date.now() - t0 < 10000);
  // disabling a plugin stops it at once
  await c.call("PUT", "/api/modules/good", { enabled: false });
  assert.equal((await c.call("POST", "/api/modules/capabilities/good.note/test", { params: { text: "още веднъж" } })).status, 400);
});
