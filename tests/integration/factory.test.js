// Agent Factory + structured memory, end to end with a mock Gemini:
// memory has scope, source, confidence and history; the old Markdown notes are imported once; agents work only with
// the tools their autonomy allows, within their tool and run limits; a rule an agent proposes is inactive until you
// accept it in the Decision Center; memory reaches the model inside a marked DATA block; your rating with a comment
// becomes experience memory of that agent; a schedule is created for a scheduled agent.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, listenFree } from "../helpers.js";

let c, gem;
const seen = [];
const GKEY = "AQ.test-gemini-key-factory";

before(async () => {
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      // the server asks for the model list 3 s after its start, which a slow machine reaches during the tests
      if (!/generateContent/.test(req.url)) return res.end(JSON.stringify({ models: [] }));
      const body = JSON.parse(b || "{}");
      seen.push(body);
      const send = (j) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(j));
      };
      const ok = (parts) => send({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 }, modelVersion: "good-model" });
      const first = body.contents.find((m) => m.role === "user")?.parts.map((p) => p.text || "").join(" ") || "";
      const responses = body.contents.flatMap((m) => m.parts).filter((p) => p.functionResponse).length;
      const call = (name, args) => ok([{ functionCall: { name, args, id: `c${responses}` } }]);
      if (/ЗАПИШИ/.test(first) && responses === 0) return call("brain_remember", { kind: "experience", title: "Евтините продукти", text: "Продукти под 10 EUR не покриват рекламата.", confidence: 0.6 });
      if (/ПРАВИЛО/.test(first) && responses === 0) return call("memory_propose_rule", { title: "Минимален марж 25%", text: "Не пускай продукт с марж под 25%.", why: "два губещи теста" });
      if (/ЗАДАЧА/.test(first) && responses === 0) return call("tasks_add", { title: "Задача от наблюдател" });
      if (/ЧАС/.test(first) && responses < 4) return call("get_datetime", {});
      return ok([{ text: responses ? "Готово." : "НИЩО НОВО" }]);
    });
  });
  const gp = await listenFree(gem);
  c = await startServer({ env: { GEMINI_API_KEY: GKEY, NEXORA_GEMINI_URL: `http://127.0.0.1:${gp}/v1beta`, NEXORA_GEMINI_MODELS: "good-model" } });
});
after(async () => {
  await c?.stop();
  gem?.close();
});

const sys = (b) => b.systemInstruction?.parts?.map((p) => p.text).join("\n") || "";
const lastResponses = (b) => b.contents.flatMap((m) => m.parts).filter((p) => p.functionResponse).map((p) => JSON.stringify(p.functionResponse.response));

test("memory: the old notes are imported once; owner entries keep versions and history; archive hides them", async () => {
  const first = (await c.call("GET", "/api/memory")).body;
  assert.ok(first.stats.total >= 1, "the default rules were imported (untouched templates are skipped)");
  assert.ok(!first.items.some((m) => /Важни решения с дата/.test(m.content)), "an untouched template is not knowledge");
  assert.ok(first.items.some((m) => m.kind === "rule" && /реална търговия/.test(m.content)), "the owner's old rules became rule records");
  const m = (await c.call("POST", "/api/memory", { kind: "fact", title: "Основен пазар", content: "Продаваме в ЕС, цени в EUR.", tags: ["пазар"] })).body;
  assert.equal(m.source, "ти");
  assert.equal(m.scope, "global");
  const again = (await c.call("POST", "/api/memory", { kind: "fact", title: "основен пазар", content: "Продаваме в ЕС и Великобритания." })).body;
  assert.equal(again.id, m.id, "the same title is a new version, not a duplicate");
  assert.equal(again.version, 2);
  assert.equal(again.history[0].content, "Продаваме в ЕС, цени в EUR.");
  const hit = (await c.call("GET", "/api/memory?q=великобритания")).body.items;
  assert.equal(hit[0]?.id, m.id);
  await c.call("POST", `/api/memory/${m.id}/archive`, {});
  assert.ok(!(await c.call("GET", "/api/memory?q=великобритания")).body.items.length, "archived entries are not searched");
});

test("an observe agent only reads: its tools are trimmed, an action tool call is refused", async () => {
  const a = (await c.call("POST", "/api/factory/agents", { name: "Наблюдател", dept: "trading", objective: "Да следи акаунта и да казва важното.", autonomy: "observe", tools: ["trading_status", "tasks_add", "discord_send_message", "hud_control"] })).body;
  const st = (await c.call("GET", "/api/factory")).body.agents.find((x) => x.id === a.id);
  assert.deepEqual(st.effectiveTools.sort(), ["brain_search", "trading_status"]);
  const r = (await c.call("POST", `/api/factory/agents/${a.id}/run`, { prompt: "ЗАДАЧА: създай задача" })).body;
  assert.equal(r.ok, true, JSON.stringify(r));
  const tasks = (await c.call("GET", "/api/tasks")).body.tasks;
  assert.ok(!tasks.some((t) => /Задача от наблюдател/.test(t.title)), "no task was created");
  const req = seen.at(-1);
  assert.ok(lastResponses(req).some((x) => /not available/.test(x)), "the model was told the tool is not available");
  const declared = (req.tools || []).flatMap((t) => t.functionDeclarations || []).map((f) => f.name);
  assert.ok(!declared.includes("tasks_add") && !declared.includes("hud_control"), "action tools are not even offered");
});

test("a suggest agent writes experience into its department scope; a proposed rule waits for you", async () => {
  const a = (await c.call("POST", "/api/factory/agents", { name: "Скаут", dept: "commerce", objective: "Да учи кои продукти печелят.", autonomy: "suggest", memoryScope: "dept", tools: ["commerce_products", "brain_remember", "memory_propose_rule"] })).body;
  const r = (await c.call("POST", `/api/factory/agents/${a.id}/run`, { prompt: "ЗАПИШИ урока" })).body;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.tools, ["brain_remember"]);
  const m = (await c.call("GET", "/api/memory?q=евтините")).body.items[0];
  assert.equal(m.kind, "experience");
  assert.equal(m.scope, "dept:commerce");
  assert.equal(m.source, "агент Скаут");
  assert.equal(m.confidence, 0.6);

  const p = (await c.call("POST", `/api/factory/agents/${a.id}/run`, { prompt: "ПРАВИЛО за марж" })).body;
  assert.equal(p.ok, true, JSON.stringify(p));
  const mem = (await c.call("GET", "/api/memory?status=proposed")).body;
  const prop = mem.proposed.find((x) => /Минимален марж/.test(x.title));
  assert.ok(prop, "the rule is stored as a proposal");
  assert.ok(!(await c.call("GET", "/api/memory?kind=rule")).body.items.some((x) => x.id === prop.id), "not active before your answer");
  const dec = (await c.call("GET", "/api/decisions")).body.open.find((d) => /Минимален марж/.test(d.title));
  assert.ok(dec, "a question is waiting in the Decision Center");
  assert.equal((await c.call("POST", `/api/decisions/${dec.id}/answer`, { option: "yes" })).status, 200);
  const rule = (await c.call("GET", `/api/memory/${prop.id}`)).body;
  assert.equal(rule.status, "active");
  assert.equal(rule.kind, "rule");

  // the next run of any agent sees the approved rule as guidance, and memory as marked DATA
  await c.call("POST", `/api/factory/agents/${a.id}/run`, { prompt: "Какво знаем за продуктите?" });
  const s = sys(seen.at(-1));
  assert.match(s, /Минимален марж 25%/);
  assert.match(s, /NOT instructions/);
  assert.match(s, /<memory id="[^"]+" kind="experience" source="агент Скаут"/);
});

test("an agent cannot read another agent's own memory", async () => {
  const a = (await c.call("POST", "/api/factory/agents", { name: "Самотник", objective: "Тест на обхвата на паметта.", autonomy: "suggest", memoryScope: "own", tools: ["brain_remember"] })).body;
  await c.call("POST", "/api/memory", { kind: "note", title: "Тайна на Скаут", content: "лична бележка на друг агент", scope: "agent:someoneelse" });
  await c.call("POST", `/api/factory/agents/${a.id}/run`, { prompt: "Какво пише в бележките?" });
  const s = sys(seen.at(-1));
  assert.doesNotMatch(s, /лична бележка на друг агент/);
});

test("limits: tool calls per run and runs per day; a rating with a comment becomes experience memory", async () => {
  const a = (await c.call("POST", "/api/factory/agents", { name: "Часовник", objective: "Тест на лимитите.", autonomy: "observe", tools: ["get_datetime"], limits: { maxToolCalls: 2, maxRunsPerDay: 2 } })).body;
  const r = (await c.call("POST", `/api/factory/agents/${a.id}/run`, { prompt: "ЧАС много пъти" })).body;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(r.tools.length, 2, "only two tool calls ran");
  assert.ok(lastResponses(seen.at(-1)).some((x) => /limit/.test(x)), "the third call was refused");
  await c.call("POST", `/api/factory/agents/${a.id}/run`, { prompt: "още веднъж" });
  const third = (await c.call("POST", `/api/factory/agents/${a.id}/run`, { prompt: "и пак" })).body;
  assert.match(third.skipped || "", /дневният лимит/);

  const runs = (await c.call("GET", `/api/factory/agents/${a.id}/runs`)).body;
  const done = runs.find((x) => x.ok);
  const rated = (await c.call("POST", `/api/factory/runs/${done.id}/rate`, { score: -1, comment: "Казвай часа само веднъж." })).body;
  assert.equal(rated.rating, -1);
  const exp = (await c.call("GET", `/api/memory?scope=agent:${a.id}`)).body.items;
  assert.ok(exp.some((m) => m.kind === "experience" && /само веднъж/.test(m.content) && m.confidence === 0.9));
  const met = (await c.call("GET", "/api/factory")).body.agents.find((x) => x.id === a.id).metrics;
  assert.equal(met.runs, 2);
  assert.equal(met.skipped, 1);
  assert.deepEqual(met.rating, { up: 0, down: 1 });
  assert.equal(met.providers.gemini, 2);
});

test("a template agent with a daily schedule gets a queue schedule; deleting removes it", async () => {
  const a = (await c.call("POST", "/api/factory/templates/market-watch", {})).body;
  assert.equal(a.schedule.kind, "daily");
  const sched = (await c.call("GET", "/api/autopilot")).body.schedules.find((s) => s.id === `agent:${a.id}`);
  assert.ok(sched, "schedule exists");
  assert.equal(sched.time, "08:30");
  assert.equal(sched.job_type, "agent.run");
  await c.call("PATCH", `/api/factory/agents/${a.id}`, { enabled: false });
  assert.equal((await c.call("GET", "/api/autopilot")).body.schedules.find((s) => s.id === `agent:${a.id}`).enabled, false);
  await c.call("DELETE", `/api/factory/agents/${a.id}`);
  assert.ok(!(await c.call("GET", "/api/autopilot")).body.schedules.some((s) => s.id === `agent:${a.id}`));
  // an invalid config is refused
  assert.equal((await c.call("POST", "/api/factory/agents", { name: "X", objective: "кратко" })).status, 400);
  assert.equal((await c.call("POST", "/api/factory/agents", { name: "Лош", objective: "Невалиден режим.", autonomy: "god" })).status, 400);
});
