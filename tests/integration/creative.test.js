// Creative Studio end to end (mocked Shopify, CJ, Meta, Gemini, ElevenLabs-free paths):
// brand kit, uploads checked by content, AI image with the product photo as reference, script + compliance,
// landing page → Shopify description only through the Autopilot, an uploaded image used in a Meta ad (image hash).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { startServer, startCommerceMock, seedLinkedProduct, listenFree, until } from "../helpers.js";
import { startAdsMock, META_TOKEN } from "../ads-mock.js";

let c, shop, ads, gem, storeId, productId;
const seen = { gemini: [] };
// 1×1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");
const upload = (buf, q) => fetch(`${c.base}/api/creative/assets/upload?${new URLSearchParams(q)}`, { method: "POST", headers: { cookie: c.cookie, "x-nexora": "1", "content-type": "application/octet-stream" }, body: buf }).then(async (r) => ({ status: r.status, body: await r.json() }));

before(async () => {
  shop = await startCommerceMock();
  ads = await startAdsMock();
  gem = http.createServer((req, res) => {
    let b = "";
    req.on("data", (d) => (b += d));
    req.on("end", () => {
      const body = JSON.parse(b || "{}");
      const model = decodeURIComponent(req.url.match(/models\/([^:]+):/)?.[1] || "");
      seen.gemini.push({ model, body });
      res.setHeader("content-type", "application/json");
      if (body.generationConfig?.responseModalities?.includes("IMAGE")) return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ inlineData: { mimeType: "image/png", data: PNG.toString("base64") } }] } }], modelVersion: model }));
      const schema = body.generationConfig?.responseJsonSchema;
      const fill = (s) => (s.type === "object" ? Object.fromEntries(Object.entries(s.properties || {}).map(([k, v]) => [k, fill(v)])) : s.type === "array" ? [fill(s.items || { type: "string" })] : ["integer", "number"].includes(s.type) ? 5 : s.type === "boolean" ? false : "Звездно небе у дома");
      res.end(JSON.stringify({ candidates: [{ content: { role: "model", parts: [{ text: JSON.stringify(schema ? fill(schema) : {}) }] } }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 10 }, modelVersion: model }));
    });
  });
  const gp = await listenFree(gem);
  c = await startServer({ env: { NEXORA_SHOPIFY_MOCK: shop.url, NEXORA_CJ_MOCK: shop.url, NEXORA_META_MOCK: `${ads.url}/meta`, GEMINI_API_KEY: "AQ.test-gemini-key-123456", NEXORA_GEMINI_URL: `http://127.0.0.1:${gp}/v1beta`, NEXORA_GEMINI_MODELS: "m-text", NEXORA_GEMINI_IMAGE_MODELS: "m-image" } });
  storeId = (await c.call("POST", "/api/commerce/stores", { domain: "nexora-test.myshopify.com", mode: "token", token: "shpat_test" })).body.id;
  await c.call("POST", "/api/commerce/suppliers/cj", { apiKey: "CJ-KEY-1234567890" });
  productId = await seedLinkedProduct(c, storeId);
  await c.call("POST", `/api/commerce/stores/${storeId}/sync`);
});
after(async () => {
  await c.stop();
  shop.close();
  ads.close();
  gem.close();
});

test("brand kit is validated and saved", async () => {
  assert.equal((await c.call("PUT", "/api/creative/brand", { colors: { primary: "red" } })).status, 400);
  const r = await c.call("PUT", "/api/creative/brand", { name: "Lumo", colors: { primary: "#112233" }, banned: ["гарантирано"] });
  assert.equal(r.status, 200);
  assert.equal(r.body.colors.primary, "#112233");
  assert.equal(r.body.colors.accent, "#F59E0B", "other colours kept");
});

test("uploads: the type is read from the bytes; a renamed script is refused; files are served with nosniff", async () => {
  const bad = await upload(Buffer.from("<script>alert(1)</script>"), { productId, title: "x.png" });
  assert.equal(bad.status, 400);
  const ok = await upload(PNG, { productId, title: "Снимка", builder: "image" });
  assert.equal(ok.status, 200, JSON.stringify(ok.body));
  assert.equal(ok.body.kind, "image");
  assert.equal(ok.body.mime, "image/png");
  const f = await fetch(c.base + ok.body.url, { headers: { cookie: c.cookie } });
  assert.equal(f.headers.get("content-type"), "image/png");
  assert.equal(f.headers.get("x-content-type-options"), "nosniff");
  assert.equal((await fetch(c.base + ok.body.url)).status, 401, "files need a session");
});

test("AI image through Gemini, saved in the library", async () => {
  const r = await c.call("POST", "/api/creative/images/generate", { productId, template: "lifestyle", aspect: "4:5" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.kind, "image");
  assert.equal(r.body.meta.ai, true);
  const req = seen.gemini.find((g) => g.model === "m-image").body;
  assert.equal(req.generationConfig.imageConfig.aspectRatio, "4:5");
  assert.match(req.contents[0].parts.at(-1).text, /No text, no logos/);
});

test("video script: AI (Gemini fallback) + policy check + brand's banned words; landing page goes to Shopify only via the Autopilot", async () => {
  const s = await c.call("POST", "/api/creative/scripts", { productId, template: "pas", durationSec: 15 });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal(s.body.kind, "script");
  assert.ok(s.body.content.scenes.length >= 1);
  assert.ok("compliance" in s.body.meta);
  assert.equal((await c.call("POST", "/api/creative/voiceovers", { scriptId: s.body.id })).status, 400, "no ElevenLabs → a clear error");

  const lp = await c.call("POST", "/api/creative/landing", { productId, policy: "Доставка 5–10 дни." });
  assert.equal(lp.status, 200, JSON.stringify(lp.body));
  assert.ok(!/<script/i.test(lp.body.content.html), "no scripts in the page");
  const ap = await c.call("POST", `/api/creative/landing/${lp.body.id}/apply`);
  assert.equal(ap.body.status, "awaiting_approval", "ASSISTED: your approval first");
  const a = (await c.call("GET", "/api/autopilot")).body.approvals.pending.find((x) => x.action === "shopify.update_description");
  await c.call("POST", `/api/autopilot/approvals/${a.id}`, { approve: true });
  await until(() => shop.seen.statuses.some((x) => x.descriptionHtml), { timeout: 10000 });
  const upd = shop.seen.statuses.find((x) => x.descriptionHtml);
  assert.match(upd.descriptionHtml, /Звездно небе/);
  assert.equal(upd.status, undefined, "the product status is never touched");
});

test("an image from the studio goes into a Meta ad as an uploaded image (hash), not a URL", async () => {
  await c.call("POST", "/api/ads/connect/meta", { token: META_TOKEN, accountId: "12345", pageId: "777", pixelId: "888" });
  await c.call("PUT", "/api/autopilot", { budgets: { ad_spend: { daily: 50, monthly: 500 } }, limits: { marketing: { maxDailyBudgetPerCampaign: 30 } } });
  const img = (await c.call("GET", `/api/creative?productId=${productId}`)).body.assets.find((x) => x.kind === "image");
  const a = (await c.call("POST", "/api/ads/creatives", { productId, platform: "meta", label: "A · небе", primaryText: "Звездно небе в стаята ти.", headline: "Небе у дома" })).body;
  const b = (await c.call("POST", "/api/ads/creatives", { productId, platform: "meta", label: "B · подарък", primaryText: "Подарък, който всички снимат.", headline: "Идеален подарък" })).body;
  assert.equal((await c.call("POST", `/api/creative/creatives/${a.id}/image`, { assetId: "nope" })).status, 400);
  const set = await c.call("POST", `/api/creative/creatives/${a.id}/image`, { assetId: img.id });
  assert.equal(set.body.image, `asset:${img.id}`);
  assert.equal((await c.call("DELETE", `/api/creative/assets/${img.id}`)).status, 400, "an image used in an ad cannot be deleted");
  const r = await c.call("POST", "/api/ads/campaigns", { productId, creativeIds: [a.id, b.id], dailyBudget: 10, country: "BG" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(ads.state.meta.images.length, 1, "the bytes were uploaded to the ad account");
  const cr = ads.state.seen.metaPosts.filter((p) => p.path === "act_12345/adcreatives").map((p) => JSON.parse(p.form.object_story_spec).link_data);
  assert.equal(cr[0].image_hash, "hash1");
  assert.equal(cr[0].picture, undefined);
  assert.equal(cr[1].image_hash, undefined);

  const perf = await c.call("GET", `/api/creative/performance?productId=${productId}`);
  assert.equal(perf.status, 200);
  assert.ok(perf.body.rows.some((x) => x.creativeId === a.id && x.assetId === img.id));
});
