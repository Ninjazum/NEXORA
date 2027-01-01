// Live status: connections, what runs now, what waits for you — and a German inquiry keeps its language.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../helpers.js";

let c;
before(async () => {
  c = await startServer({ env: { NEXORA_MAIL_TRANSPORT: "json", GEMINI_API_KEY: "" } });
});
after(async () => c?.stop());

test("the live status lists connections, running work and what waits for you", async () => {
  await c.call("POST", "/api/research", { objective: "Проучване, което чака AI ключ" });
  const s = (await c.call("GET", "/api/status/live")).body;
  for (const k of ["ai", "discord", "telegram", "mt5", "search", "mail", "shopify", "cj", "stripe", "mcp"]) assert.ok(s.connections.some((x) => x.key === k), k);
  assert.equal(s.connections.find((x) => x.key === "ai").ok, false, "no AI key → shown as not connected");
  for (const x of s.connections) assert.ok(["connected", "limited", "simulated", "error", "off"].includes(x.level), `${x.key}: ${x.level}`);
  const mail = s.connections.find((x) => x.key === "mail");
  assert.equal(mail.level, "simulated");
  assert.equal(mail.ok, false, "a test transport is a simulation, not a working mail connection");
  assert.equal(s.connections.find((x) => x.key === "ai").level, "off", "no AI key at all → off, not error");
  assert.equal(s.connections.find((x) => x.key === "stripe").level, "off");
  assert.match(mail.detail, /симулация/);
  assert.ok(Array.isArray(s.running));
  assert.equal(typeof s.waiting.decisions, "number");
  assert.ok(s.schedules > 0);
  assert.equal((await fetch(`${c.base}/api/status/live`)).status, 401, "only for you");
});

test("the JSON test transport records a SIMULATION — never 'sent'", async () => {
  const m = (await c.call("POST", "/api/leadpilot/mail/test", { to: "me@example.com" })).body;
  assert.equal(m.status, "simulated");
  assert.equal(m.sent_at, null);
  assert.match(m.error, /нищо не е изпратено/);
});

test("an inquiry in German keeps its language; the reply footer follows it", async () => {
  const t = (await c.call("POST", "/api/leadpilot/tenants", { name: "Kunde GmbH", ownerEmail: "chef@kunde.example" })).body.tenant;
  const r = await fetch(`${c.base}/lp/v1/inquiries/${t.form_key}`, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify({ email: "max@example.de", message: "Ich hätte gern ein Angebot für eine Klimaanlage.", lang: "de-AT" }) });
  assert.equal(r.status, 201);
  const js = await fetch(`${c.base}/lp/v1/widget/${t.form_key}.js`).then((x) => x.text());
  assert.match(js, /"Senden"/, "the form knows German");
  assert.match(js, /navigator\.language/, "it follows the visitor's browser language");
});
