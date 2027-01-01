// Business Commander end to end (mocked Shopify, CJ, Meta and Gemini):
// plans are drafts until approved; the ad budget must fit the monthly cap; a mission's product tests are only SMALLER
// than the Launch Engine settings; invalid AI steps are dropped; a mission runs to a report.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, startCommerceMock, listenFree, until } from "../helpers.js";

let c, shop, gem;
before(async () => {
  shop = await startCommerceMock();
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = JSON.parse(b || "{}");
      const prompt = body.contents?.map((m) => m.parts.map((p) => p.text || "").join("")).join("") || "";
      const reply = (text) => {
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 }, modelVersion: "mock" }));
      };
      if (/Business Commander of NEXORA/.test(prompt)) {
        return reply(JSON.stringify({
          title: "Стратегия за BTC", summary: "Изследване на BTC и демо.", adsEur: 99999, days: 20,
          kpis: [{ name: "Минали holdout", target: "≥ 1", metric: "strategiesPassed", op: ">=", value: 1 }],
          steps: [
            { type: "discover_strategies", title: "Изследвай BTC", why: "нужни са кандидати", paramsJson: JSON.stringify({ markets: [{ symbol: "BTCUSD", tf: "1h" }], experiments: 2 }), after: [] },
            { type: "deploy_best_strategy", title: "Пусни най-добрата", why: "демо тест", paramsJson: JSON.stringify({ symbol: "BTCUSD", tf: "2h" }), after: [1] },
            { type: "market_brief", title: "Брифинг", why: "контекст", paramsJson: "{}", after: [] },
          ],
          risks: ["Повечето идеи не минават теста."], needsFromUser: [],
        }));
      }
      const schema = body.generationConfig?.responseJsonSchema;
      if (!schema) return reply("Отчет: мисията приключи без проблеми.");
      const fill = (s) => (s.enum ? s.enum[0] : s.type === "object" ? Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, fill(v)])) : s.type === "array" ? [fill(s.items || { type: "string" })] : ["integer", "number"].includes(s.type) ? 70 : s.type === "boolean" ? false : "текст");
      reply(JSON.stringify(fill(schema)));
    });
  });
  const gp = await listenFree(gem);
  c = await startServer({ env: { NEXORA_SHOPIFY_MOCK: shop.url, NEXORA_CJ_MOCK: shop.url, GEMINI_API_KEY: "AQ.test-gemini-key-123456", NEXORA_GEMINI_URL: `http://127.0.0.1:${gp}/v1beta`, NEXORA_GEMINI_MODELS: "mock" } });
  await c.call("POST", "/api/commerce/stores", { domain: "nexora-test.myshopify.com", mode: "token", token: "shpat_test" });
  await c.call("POST", "/api/commerce/suppliers/cj", { apiKey: "CJ-KEY-1234567890" });
});
after(async () => {
  await c.stop();
  shop.close();
  gem.close();
});

const mission = async (id) => (await c.call("GET", "/api/commander")).body.missions.find((m) => m.id === id);

test("a template mission is a draft; the ad budget must fit what is free this month", async () => {
  await c.call("PUT", "/api/autopilot", { budgets: { ad_spend: { daily: 20, monthly: 40 } } });
  const r = await c.call("POST", "/api/commander/template", { template: "launch", fields: { keywords: "sunset lamp", count: 1 }, adsEur: 60, days: 14 });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.status, "draft");
  assert.equal(r.body.data.budget.adsEur, 40, "the budget is clamped to the free monthly room");
  assert.deepEqual(r.body.plan.steps.map((s) => s.type), ["hunt_products", "launch_products", "creative_pack", "report"]);
  const later = await c.call("POST", "/api/commander/template", { template: "launch", fields: { count: 1 }, adsEur: 30 });
  await c.call("POST", `/api/commander/${r.body.id}/approve`);
  const over = await c.call("POST", `/api/commander/${later.body.id}/approve`);
  assert.equal(over.status, 400, "40 € already held by the first mission");
  assert.match(over.body.error, /свободното/);
  await c.call("POST", `/api/commander/${later.body.id}/cancel`);

  // the mission hunts, then starts a launch whose test is limited to the mission's money (never larger)
  const m = await until(async () => {
    const x = await mission(r.body.id);
    return x.plan.steps[1].state !== "pending" && x.data.launches.length && x;
  }, { timeout: 20000 });
  assert.equal(m.plan.steps[0].state, "done");
  assert.ok(m.data.hunted.length >= 1, "Product Hunter found the CJ product");
  const l = (await c.call("GET", "/api/launch")).body.launches.find((x) => x.id === m.data.launches[0]);
  assert.equal(l.product_id, m.data.hunted[0], "the mission launches what it found");
  assert.equal(l.data.settings.maxTestSpend, 40, "min(launch setting 70 €, mission 40 €)");
  assert.equal(l.data.missionId, m.id);
  const x = await c.call("POST", `/api/commander/${r.body.id}/cancel`);
  assert.equal(x.body.status, "cancelled");
});

test("AI plan: unknown/invalid steps are dropped, the ad budget is clamped, report is always last", async () => {
  const r = await c.call("POST", "/api/commander/plan", { goal: "Намери стратегия за BTC и я пусни в демо." });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const p = r.body.plan;
  assert.deepEqual(p.steps.map((s) => s.type), ["discover_strategies", "market_brief", "report"]);
  assert.equal(p.dropped.length, 1, "deploy_best_strategy with tf 2h is invalid");
  assert.ok(r.body.data.budget.adsEur <= 40);
  assert.equal(r.body.data.budget.days, 20);
  await c.call("POST", `/api/commander/${r.body.id}/cancel`);
});

test("a weekly mission runs to the end and writes a report", async () => {
  await c.call("PUT", "/api/trading/config", { allowedSymbols: ["EURUSD"] });
  const r = await c.call("POST", "/api/commander/template", { template: "weekly", days: 7 });
  const a = await c.call("POST", `/api/commander/${r.body.id}/approve`, { removeSteps: ["s3"] });
  assert.deepEqual(a.body.plan.steps.map((s) => s.type), ["market_brief", "playbook", "report"], "a step you unticked is removed");
  const m = await until(async () => {
    const x = await mission(r.body.id);
    return x.status === "done" && x;
  }, { timeout: 30000 });
  assert.ok(m.plan.steps.every((s) => s.state === "done"), JSON.stringify(m.plan.steps.map((s) => [s.type, s.state, s.note])));
  assert.ok(m.data.report.summary.length > 0);
  assert.equal((await c.call("POST", `/api/commander/${r.body.id}/approve`)).status, 400, "cannot be approved twice");
});
