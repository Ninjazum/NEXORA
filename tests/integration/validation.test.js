// Production Validation end to end on mocks: real read-only probes (Shopify scopes, CJ, Meta status + account spend cap,
// AI), backup restore test, go-live gates, regression alerts — and proof that nothing was written to any account.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, startCommerceMock, listenFree, until } from "../helpers.js";
import { startAdsMock, META_TOKEN } from "../ads-mock.js";

let c, shop, ads, gem, bin;
before(async () => {
  shop = await startCommerceMock();
  ads = await startAdsMock();
  gem = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: "ok" }] } }], usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 1 }, modelVersion: "mock-flash" }));
  });
  bin = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(req.url.startsWith("/api/v3/time") ? { serverTime: Date.now() } : []));
  });
  const gp = await listenFree(gem), bp = await listenFree(bin);
  c = await startServer({ env: { NEXORA_SHOPIFY_MOCK: shop.url, NEXORA_CJ_MOCK: shop.url, NEXORA_META_MOCK: `${ads.url}/meta`, GEMINI_API_KEY: "AQ.test-gemini-key-123456", NEXORA_GEMINI_URL: `http://127.0.0.1:${gp}/v1beta`, NEXORA_GEMINI_MODELS: "mock-flash", NEXORA_BINANCE_MOCK: `http://127.0.0.1:${bp}` } });
  await c.call("POST", "/api/commerce/stores", { domain: "nexora-test.myshopify.com", mode: "token", token: "shpat_test" });
  await c.call("POST", "/api/commerce/suppliers/cj", { apiKey: "CJ-KEY-1234567890" });
  await c.call("POST", "/api/ads/connect/meta", { token: META_TOKEN, accountId: "12345", pageId: "777", pixelId: "888" });
});
after(async () => {
  await c.stop();
  shop.close();
  ads.close();
  gem.close();
  bin.close();
});

async function run() {
  const { jobId } = (await c.call("POST", "/api/validation/run")).body;
  const j = await until(async () => {
    const x = (await c.call("GET", `/api/lab/jobs/${jobId}`)).body;
    return ["done", "failed"].includes(x.status) && x;
  }, { timeout: 60000, every: 300 });
  assert.equal(j.status, "done", j.last_error);
  return (await c.call("GET", "/api/validation")).body.last;
}
const get = (rep, id) => rep.results.find((x) => x.id === id);

test("first run: missing Shopify scope, no Meta spend cap, no ad budget, no backup → clear fails with fixes", async () => {
  shop.state.scopes = ["write_products", "read_orders", "write_merchant_managed_fulfillment_orders"]; // read_inventory missing
  const rep = await run();
  assert.equal(get(rep, "shopify").status, "fail");
  assert.match(get(rep, "shopify").detail, /read_inventory/);
  assert.equal(get(rep, "meta").status, "fail");
  assert.match(get(rep, "meta").detail, /spend cap/);
  assert.match(get(rep, "meta").fix, /spending limit/);
  assert.equal(get(rep, "adbudget").status, "fail");
  assert.equal(get(rep, "backup").status, "fail");
  assert.equal(get(rep, "cj").status, "pass");
  assert.equal(get(rep, "clock").status, "pass");
  assert.equal(get(rep, "db").status, "pass");
  assert.equal(get(rep, "ai").status, "pass", get(rep, "ai").detail);
  assert.match(get(rep, "ai").detail, /Gemini: ✓/);
  assert.equal(rep.gates.ads.ready, false);
  assert.ok(rep.gates.ads.blockers.includes("Meta рекламен акаунт"));
  assert.equal(rep.gates.trading.configured, false, "no MT5 bridge in paper mode → not set up, not \"broken\"");
  assert.equal(rep.gates.shop.configured, true);
  // read-only: nothing was created or changed anywhere
  assert.equal(shop.seen.productSet, null);
  assert.equal(shop.seen.statuses.length, 0);
  assert.equal(ads.state.seen.metaPosts.length, 0);
});

test("fixed in the accounts → green; the backup really opens with the current key", async () => {
  shop.state.scopes = ["write_products", "read_orders", "read_inventory", "write_merchant_managed_fulfillment_orders", "write_orders"];
  ads.state.meta.spendCap = "30000";
  await c.call("PUT", "/api/autopilot", { budgets: { ad_spend: { daily: 20, monthly: 300 } } });
  const { jobId } = (await c.call("POST", "/api/system/backup")).body;
  await until(async () => (await c.call("GET", `/api/system/jobs/${jobId}`)).body.status === "done", { timeout: 15000 });
  const rep = await run();
  assert.equal(get(rep, "shopify").status, "pass", get(rep, "shopify").detail);
  assert.equal(get(rep, "meta").status, "pass", get(rep, "meta").detail);
  assert.match(get(rep, "meta").detail, /лимит 300/);
  assert.equal(get(rep, "restore").status, "pass", get(rep, "restore").detail);
  assert.match(get(rep, "restore").detail, /криптирани файла се отварят/);
  assert.equal(rep.gates.ads.ready, true, JSON.stringify(rep.gates.ads));
  assert.equal(rep.gates.shop.ready, true, JSON.stringify(rep.gates.shop));
});

test("a check that turns red is a regression: task + home attention", async () => {
  ads.state.meta.accountStatus = 2; // disabled by Meta
  const rep = await run();
  assert.equal(get(rep, "meta").status, "fail");
  assert.deepEqual(rep.regressions.map((x) => x.id), ["meta"]);
  const tasks = (await c.call("GET", "/api/tasks")).body;
  assert.ok((tasks.tasks || tasks).some((t) => /Meta рекламен акаунт/.test(t.title)));
  const home = (await c.call("GET", "/api/home")).body;
  assert.ok(home.attention.some((a) => /Production Validation/.test(a.text)));
});

test("the Markdown report has no secrets", async () => {
  const r = await fetch(`${c.base}/api/validation/report.md`, { headers: { cookie: c.cookie } });
  assert.equal(r.status, 200);
  const md = await r.text();
  assert.match(md, /# NEXORA · Production Validation/);
  for (const s of [META_TOKEN, "shpat_test", "CJ-KEY-1234567890", "AQ.test-gemini-key-123456"]) assert.ok(!md.includes(s), `${s.slice(0, 6)}… must not be in the report`);
});
