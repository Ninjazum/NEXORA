// Phase 4 end to end: Meta + TikTok sync, real spend in the budget, profit analytics, hard spending limit,
// profit rules (pause / scale with approval), campaign creation (PAUSED), A/B decision, emergency stop.
import { test, before, after, describe } from "node:test";
import assert from "node:assert/strict";
import { startServer, startCommerceMock, seedLinkedProduct, until } from "../helpers.js";
import { startAdsMock, metaRow, META_TOKEN, TT_TOKEN } from "../ads-mock.js";

let c, ads, shop, storeId, productId;
const run = async (path) => {
  const { jobId } = (await c.call("POST", path)).body;
  return until(async () => {
    const j = (await c.call("GET", `/api/ads/jobs/${jobId}`)).body;
    return ["done", "failed"].includes(j.status) && j;
  }, { timeout: 15000 });
};
const state = async () => (await c.call("GET", "/api/ads?days=7")).body;
const pending = async (action) => (await c.call("GET", "/api/autopilot")).body.approvals.pending.filter((a) => a.action === action);
const policy = (body) => c.call("PUT", "/api/autopilot", body);

before(async () => {
  ads = await startAdsMock();
  shop = await startCommerceMock();
  c = await startServer({ env: { NEXORA_META_MOCK: `${ads.url}/meta`, NEXORA_TIKTOK_MOCK: `${ads.url}/tt`, NEXORA_SHOPIFY_MOCK: shop.url, NEXORA_CJ_MOCK: shop.url } });
  storeId = (await c.call("POST", "/api/commerce/stores", { domain: "nexora-test.myshopify.com", mode: "token", token: "shpat_test" })).body.id;
  await c.call("POST", "/api/commerce/suppliers/cj", { apiKey: "CJ-KEY-1234567890" });
  productId = await seedLinkedProduct(c, storeId);
  await c.call("POST", `/api/commerce/stores/${storeId}/sync`);
});
after(async () => {
  await c.stop();
  ads.close();
  shop.close();
});

describe("connections & sync", () => {
  test("bad credentials are rejected; good ones are stored encrypted", async () => {
    assert.equal((await c.call("POST", "/api/ads/connect/meta", { token: "short", accountId: "12345" })).status, 400);
    assert.equal((await c.call("POST", "/api/ads/connect/meta", { token: "x".repeat(30), accountId: "12345" })).status, 400, "Meta refuses the token");
    const m = await c.call("POST", "/api/ads/connect/meta", { token: META_TOKEN, accountId: "12345", pageId: "777", pixelId: "888" });
    assert.equal(m.status, 200, JSON.stringify(m.body));
    const t = await c.call("POST", "/api/ads/connect/tiktok", { token: TT_TOKEN, advertiserId: "555000111" });
    assert.equal(t.status, 200, JSON.stringify(t.body));
    const fs = await import("node:fs");
    assert.ok(!fs.readFileSync(`${c.dir}/ads-secrets.json`, "utf8").includes(META_TOKEN), "tokens are encrypted on disk");
  });

  test("sync: both platforms, real spend lands in the ad budget", async () => {
    ads.state.meta.insights = [metaRow("a1", { spend: 12, impressions: 3000, clicks: 60, purchases: 2, revenue: 59.98 }), metaRow("a2", { spend: 8, impressions: 2000, clicks: 30 })];
    ads.state.tt.report = [{ dimensions: { ad_id: "9001", stat_time_day: `${new Date().toLocaleDateString("sv-SE")} 00:00:00` }, metrics: { spend: "5", impressions: "4000", clicks: "40", complete_payment: "1", complete_payment_roas: "6" } }];
    const j = await run("/api/ads/sync");
    assert.equal(j.status, "done", j.last_error);
    const s = await state();
    assert.equal(s.campaigns.length, 2);
    assert.equal(s.spend.today, 25);
    const tt = s.campaigns.find((x) => x.platform === "tiktok");
    assert.equal(tt.revenue, 30, "TikTok revenue = spend × ROAS");
    const b = (await c.call("GET", "/api/autopilot")).body.budgets.find((x) => x.id === "ad_spend");
    assert.equal(b.usage.day, 25);
    assert.equal(j.result.guard.level, "nocap", "no cap configured → NEXORA warns and does not pause anything");
    assert.equal(ads.state.meta.campaigns[0].status, "ACTIVE");
  });

  test("profit analytics once a campaign is linked to a product", async () => {
    await c.call("PUT", "/api/ads/links", { platform: "meta", campaignId: "c1", productId });
    const s = await state();
    const camp = s.campaigns.find((x) => x.id === "c1");
    const ue = s.products.find((p) => p.id === productId).economics;
    assert.ok(ue.breakEvenRoas > 1);
    assert.equal(camp.roas, +(59.98 / 20).toFixed(2));
    const units = 59.98 / ue.price;
    assert.ok(Math.abs(camp.profit - (units * ue.profitPerSale - 20)) < 0.02, `${camp.profit}`);
  });
});

describe("hard limits", () => {
  test("hard caps hold for your clicks too", async () => {
    await policy({ budgets: { ad_spend: { daily: 100, monthly: 1000 } }, limits: { marketing: { maxDailyBudgetPerCampaign: 50 } } });
    const over = await c.call("POST", "/api/ads/budget", { platform: "meta", level: "campaign", id: "c1", to: 80 });
    assert.equal(over.status, 400);
    assert.match(over.body.error, /над лимита/);
    const ok = await c.call("POST", "/api/ads/budget", { platform: "meta", level: "campaign", id: "c1", to: 25 });
    assert.equal(ok.body.status, "executed", JSON.stringify(ok.body));
    assert.equal(ads.state.meta.campaigns[0].daily_budget, "2500");
    const noConfirm = await c.call("POST", "/api/ads/activate", { platform: "meta", level: "campaign", id: "c1" });
    assert.equal(noConfirm.status, 400);
  });

  test("no cap + rule 'pause' → active campaigns are stopped (configurable, default only warns)", async () => {
    await policy({ engines: { marketing: { enabled: true, mode: "assisted" } }, budgets: { ad_spend: { daily: 0, monthly: 0 } }, limits: { marketing: { noCapAction: "pause" } } });
    const j = await run("/api/ads/sync");
    assert.equal(j.result.guard.level, "nocap");
    await until(() => ads.state.meta.campaigns[0].status === "PAUSED");
    ads.state.meta.campaigns[0].status = "ACTIVE";
    ads.state.tt.adgroups[0].operation_status = "ENABLE";
    await policy({ limits: { marketing: { noCapAction: "warn" } } });
  });

  test("spend not reported yet is counted: stops BEFORE the cap when reporting lags", async () => {
    // reported today: 25 € (< 90 % of 40 €) — but with 10 h of possible unreported spend the guard must stop
    await policy({ budgets: { ad_spend: { daily: 40, monthly: 1000 } }, limits: { marketing: { reportingLagMin: 600 } } });
    const j = await run("/api/ads/sync");
    assert.equal(j.result.guard.spentDay, 25);
    assert.ok(j.result.guard.reserve > 10, JSON.stringify(j.result.guard));
    assert.equal(j.result.guard.level, "stop");
    await until(() => ads.state.meta.campaigns[0].status === "PAUSED");
    ads.state.meta.campaigns[0].status = "ACTIVE";
    ads.state.tt.adgroups[0].operation_status = "ENABLE";
    await policy({ limits: { marketing: { reportingLagMin: 60 } } });
  });

  test("daily cap reached → every active campaign is paused, even in ASSISTED", async () => {
    await policy({ engines: { marketing: { enabled: true, mode: "assisted" } }, budgets: { ad_spend: { daily: 20, monthly: 1000 } } });
    const j = await run("/api/ads/sync");
    assert.equal(j.result.guard.level, "stop");
    await until(() => ads.state.meta.campaigns[0].status === "PAUSED" && ads.state.tt.adgroups[0].operation_status === "DISABLE");
    assert.ok(ads.state.seen.ttPosts.some((p) => p.path === "/adgroup/status/update/"), "TikTok campaigns are paused through their ad groups");
    assert.equal((await pending("ads.pause")).length, 0, "protective pauses do not wait for approval");
  });
});

describe("profit rules", () => {
  test("a losing ad is paused (autonomous); a winner's budget increase always waits for approval", async () => {
    // back to spending: re-enable everything in the mock and raise the cap
    ads.state.meta.campaigns[0].status = "ACTIVE";
    ads.state.tt.adgroups[0].operation_status = "ENABLE";
    await policy({ globalMode: "autonomous", engines: { marketing: { enabled: true, mode: "autonomous" } }, budgets: { ad_spend: { daily: 500, monthly: 5000 } }, limits: { marketing: { maxDailyBudgetPerCampaign: 100 } } });
    const ue = (await state()).products.find((p) => p.id === productId).economics;
    // a1 sells well, a2 burns money with no sale
    ads.state.meta.insights = [metaRow("a1", { spend: 30, impressions: 9000, clicks: 300, purchases: 6, revenue: 6 * ue.price }), metaRow("a2", { spend: +(ue.breakEvenCpa * 2).toFixed(2), impressions: 9000, clicks: 120 })];
    await run("/api/ads/sync");
    const j = await run("/api/ads/optimize");
    assert.equal(j.status, "done", j.last_error);
    const a2 = j.result.paused.find((p) => p.name === "Lamp · B");
    assert.equal(a2?.status, "executed", JSON.stringify(j.result));
    assert.equal(ads.state.meta.ads.find((a) => a.id === "a2").status, "PAUSED");
    assert.equal(ads.state.meta.ads.find((a) => a.id === "a1").status, "ACTIVE");
    const scale = j.result.scale.find((s) => s.name === "Lamp · Sales");
    assert.equal(scale?.status, "awaiting_approval", JSON.stringify(j.result.scale));
    assert.equal(ads.state.meta.campaigns[0].daily_budget, "2500", "nothing changed before approval");
    const ap = await pending("ads.set_budget");
    assert.match(ap[0].details.reason, /винаги с одобрение/);
    await c.call("POST", `/api/autopilot/approvals/${ap[0].id}`, { approve: true });
    await until(() => ads.state.meta.campaigns[0].daily_budget === "3000");
  });
});

describe("Campaign Manager, creatives, A/B", () => {
  let good, other;
  test("creatives are checked against ad policy", async () => {
    const bad = (await c.call("POST", "/api/ads/creatives", { productId, platform: "meta", label: "X", primaryText: "Гарантира 100% резултат за 3 дни!", headline: "Чудо" })).body;
    assert.equal(bad.status, "blocked");
    good = (await c.call("POST", "/api/ads/creatives", { productId, platform: "meta", label: "A · уют", primaryText: "Превърни всяка вечер в залез у дома.", headline: "Залез всяка вечер" })).body;
    other = (await c.call("POST", "/api/ads/creatives", { productId, platform: "meta", label: "B · подарък", primaryText: "Подаръкът, който всички снимат.", headline: "Идеален подарък" })).body;
    assert.equal(good.status, "ready");
    const blocked = await c.call("POST", "/api/ads/campaigns", { productId, creativeIds: [good.id, bad.id], dailyBudget: 10, country: "BG" });
    assert.equal(blocked.status, 400);
    assert.match(blocked.body.error, /рекламна политика/);
  });

  test("a new campaign is created PAUSED with one ad per variant and an A/B test", async () => {
    const r = await c.call("POST", "/api/ads/campaigns", { productId, creativeIds: [good.id, other.id], dailyBudget: 10, country: "BG" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.status, "executed");
    const posts = ads.state.seen.metaPosts.filter((p) => p.path.startsWith("act_12345/"));
    assert.ok(posts.filter((p) => ["act_12345/campaigns", "act_12345/adsets", "act_12345/ads"].includes(p.path)).every((p) => p.form.status === "PAUSED"), "everything is created paused");
    const adset = posts.find((p) => p.path === "act_12345/adsets").form;
    assert.equal(adset.daily_budget, "1000");
    assert.equal(JSON.parse(adset.promoted_object).pixel_id, "888");
    assert.match(JSON.parse(posts.find((p) => p.path === "act_12345/adcreatives").form.object_story_spec).link_data.link, /\/products\/led$/);
    const ex = (await c.call("GET", "/api/ads/experiments")).body.experiments;
    assert.equal(ex[0].variants.length, 2);
    assert.equal(ex[0].status, "running");
  });

  test("A/B: significant CTR difference → winner, loser paused", async () => {
    const ex = (await c.call("GET", "/api/ads/experiments")).body.experiments[0];
    const [va, vb] = ex.variants;
    // make the new ads active as if you had pressed "Пусни"
    for (const a of ads.state.meta.ads.filter((x) => [va.adId, vb.adId].includes(x.id))) a.status = "ACTIVE";
    const row = (ad, clicks) => ({ ...metaRow(ad, { spend: 5, impressions: 5000, clicks }), campaign_id: ex.campaign_id, adset_id: ex.adset_id });
    ads.state.meta.insights = [...ads.state.meta.insights, row(va.adId, 150), row(vb.adId, 60)];
    await run("/api/ads/sync");
    const j = await run("/api/ads/optimize");
    const done = (await c.call("GET", "/api/ads/experiments")).body.experiments[0];
    assert.equal(done.status, "decided", JSON.stringify(done.live || done.result));
    assert.equal(done.result.winner, va.label);
    assert.ok(done.result.tests[0].p < 0.05);
    assert.equal(j.result.experiments.find((x) => x.variant === vb.label)?.status, "executed");
    assert.equal(ads.state.meta.ads.find((a) => a.id === vb.adId).status, "PAUSED");
  });

  test("activating spend needs confirmation and must fit the daily cap", async () => {
    await policy({ budgets: { ad_spend: { daily: 31, monthly: 5000 } } });
    const camp = ads.state.meta.campaigns.find((x) => x.id.startsWith("n"));
    camp.status = "PAUSED";
    await run("/api/ads/sync");
    const r = await c.call("POST", "/api/ads/activate", { platform: "meta", level: "campaign", id: camp.id, confirm: true });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /лимит/);
  });
});

describe("emergency stop", () => {
  test("pauses every active campaign in every ad account", async () => {
    ads.state.meta.campaigns[0].status = "ACTIVE";
    await run("/api/ads/sync");
    await c.call("POST", "/api/autopilot/emergency", { reason: "test" });
    await until(() => ads.state.meta.campaigns.every((x) => x.status === "PAUSED"));
    await c.call("POST", "/api/autopilot/resume");
  });
});
