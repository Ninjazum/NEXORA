// Meta and TikTok: what the current API versions require, currencies without cents, and no double campaigns.
import { mockServer } from "../connection-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";

const meta = { posts: [], deleted: [], currency: "JPY", fail: {}, budgets: {} };
const metaServer = await mockServer((r) => {
  const p = r.path.slice(1), err = (status, code) => ({ status, error: { message: `m${code}`, code } });
  if (r.method === "DELETE") return meta.deleted.push(p), { success: true };
  const f = meta.fail[`${r.method} ${p}`];
  if (f?.length) return err(...f.shift());
  if (r.method === "POST") {
    meta.posts.push({ p, form: r.form });
    if (p.endsWith("/campaigns") && r.form.is_adset_budget_sharing_enabled === undefined) return err(400, 4834011);
    if (r.form.daily_budget) meta.budgets[p] = r.form.daily_budget;
    return { id: `id${meta.posts.length}`, success: true };
  }
  if (p === "act_123456") return { name: "A", currency: meta.currency, account_status: 1, timezone_name: "UTC", amount_spent: "5000", spend_cap: "0" };
  if (p.endsWith("/campaigns")) return { data: [{ id: "c1", name: "C", status: "PAUSED", daily_budget: "3000" }] };
  if (/\/(adsets|ads|insights)$/.test(p)) return { data: [] };
  return { id: p, daily_budget: meta.budgets[p] };
});
const tt = { ranges: [] };
const ttServer = await mockServer((r) => {
  const page = (list, n = 1) => ({ code: 0, data: { list, page_info: { total_page: n } } });
  if (r.path.includes("/advertiser/info/")) return page([{ advertiser_id: "1", name: "T", currency: "EUR" }]);
  if (r.path.includes("/report/")) {
    tt.ranges.push([r.query.get("start_date"), r.query.get("end_date"), r.query.get("page_size")]);
    return page([{ dimensions: { ad_id: "9", stat_time_day: `${r.query.get("end_date")} 00:00:00` }, metrics: { spend: "1.5", impressions: "10", clicks: "1" } }], 25);
  }
  return page([]);
});
Object.assign(process.env, { NEXORA_META_MOCK: metaServer.url, NEXORA_TIKTOK_MOCK: ttServer.url });
const M = await import("../../server/ads/meta.js");
const T = await import("../../server/ads/tiktok.js");
const { adsDb } = await import("../../server/ads/store.js");
after(() => {
  metaServer.close();
  ttServer.close();
  setTimeout(() => process.exit(), 200).unref();
});
const camp = { name: "Lamp", dailyBudget: 3000, country: "JP", link: "https://s.example", variants: [{ label: "A", primaryText: "t", headline: "h" }] };

test("a new campaign carries the fields Meta requires, paused, with whole yen", async () => {
  await M.connectMeta({ token: "x".repeat(30), accountId: 123456, pageId: "1", pixelId: "2" });
  await M.metaCreateCampaign(camp);
  const by = (end) => meta.posts.find((x) => x.p.endsWith(end)).form;
  assert.equal(by("/campaigns").is_adset_budget_sharing_enabled, "false");
  assert.equal(by("/adsets").daily_budget, "3000", "yen have no cents");
  assert.equal(JSON.parse(by("/adsets").targeting).targeting_automation.advantage_audience, 0);
  assert.ok(["/campaigns", "/adsets", "/ads"].every((e) => by(e).status === "PAUSED"));
});
test("budgets are read and written in the account's own unit", async () => {
  await M.syncMeta();
  assert.equal(adsDb.get().campaigns.find((c) => c.id === "c1").dailyBudget, 3000);
  assert.equal((await M.metaSetDailyBudget("c1", 500)).dailyBudget, 500);
  assert.equal(meta.budgets.c1, "500");
  meta.currency = "EUR";
  await M.syncMeta();
  assert.equal(adsDb.get().campaigns.find((c) => c.id === "c1").dailyBudget, 30);
  await M.metaSetDailyBudget("c1", 12.5);
  assert.equal(meta.budgets.c1, "1250");
  assert.equal((await M.metaProbe()).amountSpent, 50);
  assert.equal((await M.metaProbe()).spendCap, null);
});
test("a failure half-way removes the started campaign", async () => {
  meta.fail["POST act_123456/adsets"] = [[400, 100]];
  await assert.rejects(M.metaCreateCampaign(camp), /m100/);
  assert.equal(meta.deleted.length, 1);
  assert.match(meta.deleted[0], /^id\d+$/);
});
test("a server error is repeated for reading, never for creating", async () => {
  meta.posts.length = 0;
  meta.fail["POST act_123456/campaigns"] = [[500, 2]];
  await assert.rejects(M.metaCreateCampaign(camp), /m2/);
  assert.equal(meta.posts.length, 0, "no second campaign");
  meta.fail["GET act_123456"] = [[500, 2]];
  assert.equal((await M.metaProbe()).name, "A");
  meta.fail["GET act_123456"] = [[400, 190]];
  await assert.rejects(M.metaProbe(), /токенът е изтекъл/);
});
test("TikTok: a daily report of exactly 30 days, and all of its pages", async () => {
  await T.connectTiktok({ token: "y".repeat(30), advertiserId: "1234567890" });
  await T.syncTiktok({ days: 90 });
  const [a, b, size] = tt.ranges[0];
  assert.equal(Math.round((Date.parse(b) - Date.parse(a)) / 86400_000) + 1, 30);
  assert.equal(size, "1000");
  assert.equal(tt.ranges.length, 25, "no page is dropped");
});
