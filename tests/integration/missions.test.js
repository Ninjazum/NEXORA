// Universal core: Capability Registry (modules on/off), a plugin loaded only after you enable it (with its declared
// permissions), the Decision Center (a mission asks you, waits, resumes), pause/resume, parallel steps, a replan that
// adds a capability only through your approval, and a recurring mission.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree, until } from "../helpers.js";

let c, gem, gp;
const plans = {
  ask: { title: "Пазар", summary: "Пита за пазара, после брифинг.", adsEur: 0, days: 10, kpis: [{ name: "Брифинг", target: "1", metric: "", op: "", value: 0 }], steps: [{ type: "ask_owner", title: "Кой пазар първо?", why: "изборът променя плана", paramsJson: JSON.stringify({ question: "Кой пазар да проуча първо?", options: ["Германия", "България"], allowText: true, kind: "choice" }), after: [] }, { type: "market_brief", title: "Брифинг", why: "контекст", paramsJson: "{}", after: [1] }], risks: [], needsFromUser: [] },
  plugin: { title: "Бележка", summary: "Плъгин стъпка.", adsEur: 0, days: 5, kpis: [], steps: [{ type: "hello-note.note", title: "Бележка", why: "тест", paramsJson: JSON.stringify({ text: "Провери доставчика утре" }), after: [] }], risks: [], needsFromUser: [] },
  replan: { title: "Ново", summary: "Добавя търсене на продукти.", adsEur: 0, days: 10, kpis: [], steps: [{ type: "hunt_products", title: "Търси лампи", why: "нова посока", paramsJson: JSON.stringify({ keywords: ["sunset lamp"] }), after: [] }], risks: [], needsFromUser: [] },
};
const env = () => ({ GEMINI_API_KEY: "AQ.test-gemini-key-123456", NEXORA_GEMINI_URL: `http://127.0.0.1:${gp}/v1beta`, NEXORA_GEMINI_MODELS: "mock" });

before(async () => {
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (!/generateContent/.test(req.url)) return res.end(JSON.stringify({ models: [] }));
      const body = JSON.parse(b || "{}");
      const prompt = body.contents.map((m) => m.parts.map((p) => p.text || "").join("")).join("");
      const reply = (text) => res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 }, modelVersion: "mock" }));
      if (/Business Commander of NEXORA/.test(prompt)) return reply(JSON.stringify(/WORK SO FAR/.test(prompt) ? plans.replan : /plugin-test/.test(prompt) ? plans.plugin : plans.ask));
      const schema = body.generationConfig?.responseJsonSchema;
      if (!schema) return reply("Кратко обяснение на вариантите.");
      const fill = (s) => (s.enum ? s.enum[0] : s.type === "object" ? Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, fill(v)])) : s.type === "array" ? [fill(s.items || { type: "string" })] : ["integer", "number"].includes(s.type) ? 1 : s.type === "boolean" ? false : "текст");
      reply(JSON.stringify(fill(schema)));
    });
  });
  gp = await listenFree(gem);
  c = await startServer({ env: env() });
  await c.call("PUT", "/api/trading/config", { allowedSymbols: ["EURUSD"] });
});
after(async () => {
  await c.stop();
  gem.close();
});

const mission = async (id) => (await c.call("GET", "/api/commander")).body.missions.find((m) => m.id === id);
const waitMission = (id, pred, timeout = 20000) => until(async () => {
  const m = await mission(id);
  return pred(m) && m;
}, { timeout, every: 300 });

test("registry: modules with capabilities; a disabled module disappears from planning", async () => {
  const d = (await c.call("GET", "/api/modules")).body;
  assert.deepEqual(d.modules.filter((m) => m.builtin).map((m) => m.id).sort(), ["agents", "commerce", "core", "marketing", "trading"]);
  const trading = d.modules.find((m) => m.id === "trading");
  assert.ok(trading.capabilities.some((x) => x.id === "discover_strategies" && x.risk === "low"));
  assert.ok(d.modules.find((m) => m.id === "commerce").capabilities.some((x) => x.id === "launch_products" && x.risk === "high"));
  assert.ok(d.plugins.some((p) => p.id === "hello-note" && !p.enabled), "the example plugin is OFF until you enable it");
  await c.call("PUT", "/api/modules/trading", { enabled: false });
  const r = (await c.call("POST", "/api/commander/template", { template: "trading", days: 7 })).body;
  assert.deepEqual(r.plan.steps.map((s) => s.type), ["report"]);
  assert.equal(r.plan.dropped.length, 2, "both trading steps refused: module off");
  await c.call("PUT", "/api/modules/trading", { enabled: true });
  await c.call("POST", `/api/commander/${r.id}/cancel`);
});

test("Decision Center: the mission asks, waits, and continues with your answer", async () => {
  const m0 = (await c.call("POST", "/api/commander/plan", { goal: "ask-test: проучи нов пазар" })).body;
  assert.deepEqual(m0.plan.steps.map((s) => [s.type, s.after]), [["ask_owner", []], ["market_brief", ["s1"]], ["report", ["s1", "s2"]]]);
  await c.call("POST", `/api/commander/${m0.id}/approve`);
  const w = await waitMission(m0.id, (m) => m.plan.steps[0].state === "waiting");
  assert.equal(w.plan.steps[1].state, "pending", "the brief waits for the answer");
  const dec = (await c.call("GET", "/api/decisions")).body.open.find((d) => d.mission_id === m0.id);
  assert.equal(dec.kind, "choice");
  assert.deepEqual(dec.options.map((o) => o.label), ["Германия", "България"]);
  assert.match(dec.code, /^[0-9A-F]{6}$/);
  // "tell me more" → the mission explains (AI), the question stays open
  await c.call("POST", `/api/decisions/${dec.id}/more`, { question: "кое е по-евтино?" });
  await until(async () => (await c.call("GET", "/api/decisions")).body.open.find((d) => d.id === dec.id).notes.some((n) => /Обяснение/.test(n.text)), { timeout: 10000 });
  assert.equal((await c.call("POST", `/api/decisions/${dec.id}/answer`, { option: "o9" })).status, 400);
  await c.call("POST", `/api/decisions/${dec.id}/answer`, { option: "o2", text: "с малък бюджет" });
  const m = await waitMission(m0.id, (x) => x.status === "done");
  assert.equal(m.data.answers.s1.label, "България");
  assert.equal(m.data.answers.s1.text, "с малък бюджет");
  assert.ok(m.plan.steps.every((s) => s.state === "done"));
  const home = (await c.call("GET", "/api/home")).body;
  assert.ok(!home.attention.some((a) => a.area === "Решения"), "no open questions left");
});

test("parallel steps, pause / resume, recurring", async () => {
  const r = (await c.call("POST", "/api/commander/template", { template: "weekly", days: 7 })).body;
  assert.deepEqual(r.plan.steps.slice(0, 3).map((s) => s.after), [[], [], []], "independent steps start together");
  await c.call("POST", `/api/commander/${r.id}/approve`, { recurrenceDays: 7 });
  const done = await waitMission(r.id, (m) => m.status === "done", 30000);
  assert.ok(done.plan.steps.every((s) => s.state === "done"), JSON.stringify(done.plan.steps.map((s) => [s.type, s.state, s.note])));
  // recurrence: the next one exists, approved by the recurrence, and starts in 7 days
  const next = await until(async () => (await c.call("GET", "/api/commander")).body.missions.find((m) => m.data.source === `повторение на ${r.id}`), { timeout: 10000 });
  assert.equal(next.status, "running");
  assert.ok(next.next_at > Date.now() + 6 * 86400e3);
  // pause: nothing runs; resume: it continues
  assert.equal((await c.call("POST", `/api/commander/${next.id}/pause`)).body.status, "paused");
  await c.call("POST", `/api/commander/${next.id}/advance`);
  assert.equal((await mission(next.id)).plan.steps[0].state, "pending");
  assert.equal((await c.call("POST", `/api/commander/${next.id}/resume`)).body.status, "running");
  await c.call("POST", `/api/commander/${next.id}/cancel`);
});

test("a recurring mission keeps its business and does NOT start by itself when the business is paused", async () => {
  const biz = (await c.call("POST", "/api/business", { name: "Рекурентен тест", type: "automation", status: "active" })).body;
  const r = (await c.call("POST", "/api/commander/template", { template: "weekly", days: 7, businessId: biz.id })).body;
  assert.equal(r.data.businessId, biz.id);
  await c.call("POST", `/api/commander/${r.id}/approve`, { recurrenceDays: 7 });
  // the business is paused while the first run is going
  await c.call("PATCH", `/api/business/${biz.id}`, { status: "paused" });
  await waitMission(r.id, (m) => m.status === "done", 30000);
  const next = await until(async () => (await c.call("GET", "/api/commander")).body.missions.find((m) => m.data.source === `повторение на ${r.id}`), { timeout: 10000 });
  assert.equal(next.data.businessId, biz.id, "the copy stays with the same business");
  assert.equal(next.status, "draft", "not auto-started");
  assert.match(next.data.recurBlockers.join(" "), /на пауза/);
  assert.deepEqual(next.data.allowedCaps, [], "no inherited approval while blocked");
  await c.call("POST", `/api/commander/${next.id}/cancel`);
});

test("a replan that adds a capability needs your approval; until then the mission cannot use it", async () => {
  const m0 = (await c.call("POST", "/api/commander/plan", { goal: "ask-test: втора мисия" })).body;
  await c.call("POST", `/api/commander/${m0.id}/approve`);
  await waitMission(m0.id, (m) => m.plan.steps[0].state === "waiting");
  const r = await c.call("POST", `/api/commander/${m0.id}/replan`, { instruction: "добави търсене на продукти" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const m1 = await mission(m0.id);
  assert.deepEqual(m1.data.revision.newCaps, ["hunt_products"]);
  assert.ok(!m1.data.allowedCaps.includes("hunt_products"));
  // the proposal is also a question in the Decision Center — answering there approves it
  const prop = (await c.call("GET", "/api/decisions")).body.open.find((d) => d.mission_id === m0.id && d.kind === "proposal");
  assert.ok(prop, "the new plan is in the Decision Center");
  await c.call("POST", `/api/decisions/${prop.id}/answer`, { option: "yes" });
  const m2 = await until(async () => {
    const x = await mission(m0.id);
    return !x.data.revision && x;
  }, { timeout: 10000 });
  assert.ok(m2.data.allowedCaps.includes("hunt_products"), "allowed only after your approval");
  assert.ok(m2.plan.steps.some((s) => s.type === "hunt_products"));
  assert.equal(m2.data.budget.adsEur, 0, "a replan never changes the money");
  await c.call("POST", `/api/commander/${m0.id}/cancel`);
});

test("a plugin works only after you enable it — with the permissions it declared", async () => {
  // while the plugin is off its capability is not even in the planner schema: the plan is refused
  const before = await c.call("POST", "/api/commander/plan", { goal: "plugin-test: бележка" });
  assert.equal(before.status, 400, JSON.stringify(before.body));
  assert.equal((await c.call("PUT", "/api/modules/hello-note", { enabled: true })).body.loadNeeded, true);
  const dir = c.dir;
  await c.stop({ keep: true });
  c = await startServer({ env: env(), dir });
  const mods = await until(async () => {
    const x = (await c.call("GET", "/api/modules")).body;
    return x.modules.some((m) => m.id === "hello-note") && x;
  }, { timeout: 10000 });
  assert.ok(mods.modules.some((m) => m.id === "hello-note" && !m.builtin && m.capabilities[0].id === "hello-note.note"), JSON.stringify(mods.plugins));
  const m0 = (await c.call("POST", "/api/commander/plan", { goal: "plugin-test: бележка" })).body;
  assert.deepEqual(m0.plan.steps.map((s) => s.type), ["hello-note.note", "report"]);
  await c.call("POST", `/api/commander/${m0.id}/approve`);
  await waitMission(m0.id, (m) => m.status === "done");
  const tasks = (await c.call("GET", "/api/tasks")).body;
  assert.ok((tasks.tasks || tasks).some((t) => /Провери доставчика утре/.test(t.title)));
});
