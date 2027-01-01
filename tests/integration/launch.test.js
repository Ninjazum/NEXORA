// Product Launch Engine end to end on mocked Shopify, CJ and Meta (no AI key):
// waits for your data / approvals / Shopify click, never repeats an external step, starts spend only after approval,
// stops a losing test by itself (protective pause) and survives a restart in the middle.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { startServer, startCommerceMock, until as until0 } from "../helpers.js";
import { startAdsMock, metaRow, META_TOKEN } from "../ads-mock.js";

let c, ads, shop, storeId, productId, launchId;
const env = () => ({ NEXORA_META_MOCK: `${ads.url}/meta`, NEXORA_SHOPIFY_MOCK: shop.url, NEXORA_CJ_MOCK: shop.url });
// on a timeout, show where the launch is
const until = (fn, o) => until0(fn, o).catch(async (e) => {
  const l = launchId && (await launch().catch(() => null));
  throw new Error(`${e.message} · launch: ${l ? JSON.stringify({ stage: l.stage, status: l.status, waiting: l.data.waiting, last: l.events.slice(-3) }) : "—"}`);
});
const launch = async () => (await c.call("GET", "/api/launch")).body.launches.find((l) => l.id === launchId);
/** Run the engine now and wait until the launch reaches one of the statuses/stages. */
async function advanceUntil(pred, timeout = 15000) {
  await c.call("POST", `/api/launch/${launchId}/advance`);
  return until(async () => {
    const l = await launch();
    return pred(l) && l;
  }, { timeout, every: 250 });
}
const pending = async (action) => (await c.call("GET", "/api/autopilot")).body.approvals.pending.filter((a) => a.action === action);
const approve = async (action) => {
  const ap = await until(async () => (await pending(action))[0]);
  const r = await c.call("POST", `/api/autopilot/approvals/${ap.id}`, { approve: true });
  assert.equal(r.status, 200, JSON.stringify(r.body));
};

before(async () => {
  ads = await startAdsMock();
  shop = await startCommerceMock();
  c = await startServer({ env: env() });
  storeId = (await c.call("POST", "/api/commerce/stores", { domain: "nexora-test.myshopify.com", mode: "token", token: "shpat_test" })).body.id;
  await c.call("POST", "/api/commerce/suppliers/cj", { apiKey: "CJ-KEY-1234567890" });
  const p = await c.call("POST", "/api/commerce/products", { product: { name: "Galaxy Projector", category: "Дом", supplierCost: 6.7, shippingCost: 4.2, sellPrice: 34.99, adCostPerSale: 8, demand: 80, competition: 35, wowFactor: 85, supplierRating: 4.5, shippingDays: 12 } });
  productId = p.body.id;
  await c.call("POST", `/api/commerce/products/${productId}/supplier`, { supplier: { pid: "PID1", vid: "VID1", sku: "CJSKU1-A", name: "Gold", cost: 6.2, shipping: 3.9, logistic: "CJPacket Ordinary", maxDays: 15 } });
  shop.state.productStatus = "DRAFT";
});
after(async () => {
  await c.stop();
  ads.close();
  shop.close();
});

test("market → supplier → economics run by themselves; missing ad budget and page copy wait for you", async () => {
  const r = await c.call("POST", "/api/launch", { productId });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  launchId = r.body.id;
  assert.equal((await c.call("POST", "/api/launch", { productId })).status, 400, "one launch per product");
  let l = await until(async () => (await launch())?.status === "waiting_user" && launch(), { timeout: 15000 });
  assert.equal(l.stage, "economics");
  assert.match(l.data.waiting, /лимит „Реклама“/);
  assert.ok(l.events.some((e) => e.stage === "supplier" && e.level === "ok"), "CJ stock, freight and margin checked");

  await c.call("PUT", "/api/autopilot", { budgets: { ad_spend: { daily: 50, monthly: 500 } }, limits: { marketing: { maxDailyBudgetPerCampaign: 30 } } });
  l = await advanceUntil((x) => x.stage === "content" && x.status === "waiting_user");
  assert.equal(l.data.dailyBudget, 10);
  assert.equal(l.data.maxSpend, 70);
  assert.ok(l.data.economics.breakEvenCpa > 0);
  assert.match(l.data.waiting, /продуктова страница/);
});

test("Shopify draft only after your approval, created once", async () => {
  await c.call("PATCH", `/api/commerce/products/${productId}`, { copy: { title: "Galaxy Projector", description: "Звездно небе у дома.", bullets: ["USB", "Таймер"] } });
  await advanceUntil((x) => x.stage === "draft" && x.status === "waiting_approval");
  assert.equal(shop.seen.productSet, null, "nothing created before approval");
  await approve("shopify.publish_draft");
  const l = await until(async () => {
    const x = await launch();
    return x.stage === "creatives" && x.status === "waiting_user" && x;
  }, { timeout: 15000 });
  assert.equal(shop.seen.productSet.status, "DRAFT", "always a draft");
  assert.match(l.data.waiting, /2 рекламни варианта/);
  await advanceUntil((x) => x.stage === "creatives");
  assert.equal((await pending("shopify.publish_draft")).length, 0, "re-running the stage never asks twice");
});

test("going live in Shopify is YOUR click — the engine waits for it", async () => {
  for (const [label, text, h] of [["A · небе", "Звездно небе в стаята ти всяка вечер.", "Небе у дома"], ["B · подарък", "Подаръкът, който всички снимат.", "Идеален подарък"]]) {
    const cr = await c.call("POST", "/api/ads/creatives", { productId, platform: "meta", label, primaryText: text, headline: h });
    assert.equal(cr.body.status, "ready");
  }
  let l = await advanceUntil((x) => x.stage === "live" && x.status === "waiting_user");
  assert.match(l.data.waiting, /ACTIVE/);
  assert.ok(!shop.seen.statuses.some((s) => s.status === "ACTIVE"), "NEXORA never activates a product");
  shop.state.productStatus = "ACTIVE"; // you clicked "Active" in Shopify
  await c.call("POST", `/api/commerce/stores/${storeId}/sync`);
  l = await advanceUntil((x) => x.stage === "campaign" && x.status === "waiting_user");
  assert.match(l.data.waiting, /Meta/);
  // Marketing starts in manual mode: the engine says so instead of acting
  const m = await c.call("POST", "/api/ads/connect/meta", { token: META_TOKEN, accountId: "12345", pageId: "777", pixelId: "888" });
  assert.equal(m.status, 200, JSON.stringify(m.body));
  l = await advanceUntil((x) => x.stage === "campaign" && /ръчен режим/.test(x.data.waiting || ""));
  await c.call("PUT", "/api/autopilot", { engines: { marketing: { enabled: true, mode: "assisted" } } });
});

test("campaign is created paused; spend starts only after a second approval; a restart in between changes nothing", async () => {
  await advanceUntil((x) => x.stage === "campaign" && x.status === "waiting_approval");
  await approve("ads.create_campaign");
  let l = await until(async () => {
    const x = await launch();
    return x.stage === "activate" && x.status === "waiting_approval" && x;
  }, { timeout: 15000 });
  const camp = ads.state.meta.campaigns.find((x) => x.id === l.data.campaignId);
  assert.equal(camp.status, "PAUSED");

  // restart NEXORA while the launch waits: state is in SQLite, nothing is created twice
  const created = ads.state.seen.metaPosts.filter((p) => p.path === "act_12345/campaigns").length;
  const dir = c.dir;
  await c.stop({ keep: true });
  c = await startServer({ env: env(), dir });
  l = await launch();
  assert.equal(l.stage, "activate");

  await approve("ads.activate");
  l = await until(async () => {
    const x = await launch();
    return x.stage === "monitor" && x;
  }, { timeout: 15000 });
  assert.equal(ads.state.meta.campaigns.find((x) => x.id === l.data.campaignId).status, "ACTIVE");
  assert.equal(ads.state.seen.metaPosts.filter((p) => p.path === "act_12345/campaigns").length, created, "the campaign was created exactly once");
  assert.equal((await c.call("GET", "/api/commerce/pipeline")).body.products.find((p) => p.id === productId).status, "testing");
});

test("a test that spends without orders is stopped by itself (protective pause) → loser", async () => {
  const l0 = await launch();
  const camp = ads.state.meta.campaigns.find((x) => x.id === l0.data.campaignId);
  const ad = ads.state.meta.ads.find((a) => a.campaignId === camp.id || a.campaign_id === camp.id);
  const spend = +(l0.data.economics.breakEvenCpa * 2 + 1).toFixed(2);
  ads.state.meta.insights = [{ ...metaRow(ad?.id || "x1", { spend, impressions: 4000, clicks: 50 }), campaign_id: camp.id, adset_id: ad?.adset_id || ad?.adsetId || "s1" }];
  const { jobId } = (await c.call("POST", "/api/ads/sync")).body;
  await until(async () => ["done", "failed"].includes((await c.call("GET", `/api/ads/jobs/${jobId}`)).body.status));
  const l = await advanceUntil((x) => x.status === "done", 20000);
  assert.equal(l.data.outcome, "loser", JSON.stringify(l.data));
  assert.match(l.data.stopReason, /без нито една поръчка/);
  await until(() => ads.state.meta.campaigns.find((x) => x.id === camp.id).status === "PAUSED");
  assert.equal((await pending("ads.pause")).length, 0, "stopping spend needs no approval");
  assert.equal((await pending("ads.set_budget")).length, 0, "a loser is never scaled");
});

test("cancel and settings", async () => {
  assert.equal((await c.call("POST", `/api/launch/${launchId}/cancel`)).status, 400, "a finished launch cannot be cancelled");
  assert.equal((await c.call("PUT", "/api/launch/settings", { testDailyBudget: -1 })).status, 400);
  const s = await c.call("PUT", "/api/launch/settings", { testDays: 10 });
  assert.equal(s.body.testDays, 10);
});
