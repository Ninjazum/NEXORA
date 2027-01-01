import { holoFixture } from "../fixtures.js";
// Phase 2 + 6 — Knowledge Galaxy, Total Recall, Time Machine and HOLO served offline by NEXORA:
//   the graph links memories / missions / businesses / research and its sites / tags; asOf hides what came later
//   and what was archived before; Total Recall captures and forgets moments, and chat capture can be switched off;
//   HOLO needs your login, has no internet address left in it, gets the camera only on /holo/, cannot read files
//   outside vendor/ and props/, and its cards are NEXORA's knowledge.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer } from "../helpers.js";

const holoDir = holoFixture();
let c;
before(async () => {
  c = await startServer({ env: { NEXORA_HOLO_DIR: holoDir, GEMINI_API_KEY: "" } });
});
after(async () => c?.stop());

test("the graph links what NEXORA knows; Time Machine shows it as it was", async () => {
  const biz = (await c.call("POST", "/api/business", { name: "Галактика ООД", type: "automation", status: "active" })).body;
  const m1 = (await c.call("POST", "/api/memory", { kind: "fact", title: "Климатиците се продават през юни", content: "Сезонен пик през юни и юли.", tags: ["hvac", "сезон"], scope: `business:${biz.id}` })).body;
  await c.call("POST", "/api/memory", { kind: "decision", title: "Фокус върху Пловдив", content: "Първо Пловдив.", tags: ["hvac"] });
  const g = (await c.call("GET", "/api/knowledge/graph")).body;
  const ids = new Set(g.nodes.map((n) => n.id));
  assert.ok(ids.has(`business:${biz.id}`));
  const mem = g.nodes.find((n) => n.type === "memory" && n.label.includes("Климатиците"));
  assert.ok(mem, "memory node");
  assert.equal(mem.route, "memory");
  assert.ok(g.edges.some((e) => e.source === mem.id && e.target === `business:${biz.id}`), "memory → business");
  assert.ok(ids.has("tag:hvac"), "a tag shared by two memories is a node");
  assert.ok(!ids.has("tag:сезон"), "a tag on one thing only is left out");
  assert.ok(g.edges.some((e) => e.target === "tag:hvac"));
  // Time Machine: before everything → empty; now → all
  const past = (await c.call("GET", `/api/knowledge/graph?asOf=${Date.now() - 86400e3}`)).body;
  assert.equal(past.nodes.length, 0);
  const q = (await c.call("GET", `/api/knowledge/graph?q=${encodeURIComponent("Пловдив")}`)).body;
  assert.ok(q.nodes.some((n) => n.label === "Фокус върху Пловдив"));
  assert.ok(!q.nodes.some((n) => n.id === `business:${biz.id}`), "the text filter keeps matches and their neighbours only");
  assert.ok(m1.id || m1.memory?.id);
});

test("Total Recall: capture, timeline, forget; chat capture can be switched off", async () => {
  const r = (await c.call("POST", "/api/knowledge/recall", { title: "Обадих се на доставчика", body: "Цена 120 € за монтаж" })).body;
  assert.ok(r.id);
  const tl = (await c.call("GET", "/api/knowledge/timeline")).body;
  assert.equal(tl[0].label, "Обадих се на доставчика", "newest first");
  assert.ok((await c.call("GET", "/api/knowledge/graph")).body.nodes.some((n) => n.id === `recall:${r.id}`));
  assert.equal((await c.call("DELETE", `/api/knowledge/recall/${r.id}`)).body.deleted, 1);
  assert.ok(!(await c.call("GET", "/api/knowledge/timeline")).body.some((x) => x.id === `recall:${r.id}`));
  assert.equal((await c.call("GET", "/api/knowledge/settings")).body.chats, true);
  assert.equal((await c.call("PUT", "/api/knowledge/settings", { chats: false })).body.chats, false);
});

test("HOLO: login required, fully offline page, camera only here, no files outside vendor/ and props/", async () => {
  assert.equal((await fetch(`${c.base}/holo/`)).status, 401, "no login → no page");
  assert.equal((await fetch(`${c.base}/holo/vendor/three.module.js`)).status, 401);
  assert.equal((await fetch(`${c.base}/api/holo/tree`)).status, 401);
  const res = await fetch(`${c.base}/holo/`, { headers: { cookie: c.cookie } });
  assert.equal(res.status, 200);
  const html = await res.text();
  const js = await fetch(`${c.base}/holo/app.mjs`, { headers: { cookie: c.cookie } }).then((x) => x.text());
  assert.doesNotMatch(html + js, /jsdelivr|googleapis|unpkg|cdnjs/, "no CDN left");
  assert.match(html, /\/holo\/app\.mjs/);
  assert.match(html, /MIT/, "the original licence notice is kept");
  assert.match(js, /fetch\('\/api\/holo\/tree'\)/);
  assert.match(js, /'x-nexora':'1'/, "POSTs carry the CSRF header");
  assert.match(res.headers.get("permissions-policy"), /camera=\(self\)/);
  const csp = res.headers.get("content-security-policy");
  assert.match(csp, /script-src 'self' 'sha256-[^']+' 'wasm-unsafe-eval'/);
  assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/, "no inline scripts allowed");
  assert.match(csp, /connect-src 'self'/);
  // the rest of NEXORA keeps the camera off
  assert.match((await fetch(`${c.base}/`)).headers.get("permissions-policy"), /camera=\(\)/);
  const wasm = await fetch(`${c.base}/holo/vendor/wasm/vision_wasm_internal.wasm`, { headers: { cookie: c.cookie } });
  assert.equal(wasm.status, 200);
  assert.equal(wasm.headers.get("content-type"), "application/wasm");
  assert.equal((await fetch(`${c.base}/holo/vendor/..%2F..%2Fserver.py`, { headers: { cookie: c.cookie } })).status, 404, "no traversal");
  assert.equal((await fetch(`${c.base}/holo/vendor/../holo.json`, { headers: { cookie: c.cookie } })).status, 404);
  assert.deepEqual((await c.call("GET", "/api/holo/props")).body, ["apollo-11-module.glb", "triceratops.glb"]);
  const tree = (await c.call("GET", "/api/holo/tree")).body;
  assert.ok(tree.some((f) => f.name === "ФАКТИ" && f.files.some((x) => /Климатиците/.test(x.title))), "the orbs are NEXORA's knowledge");
  assert.ok(tree.every((f) => f.files.every((x) => x.title.length <= 48 && x.body.length <= 420)));
  assert.equal((await c.call("POST", "/api/holo/state", { event: "pin", card: "x" })).status, 200);
});
