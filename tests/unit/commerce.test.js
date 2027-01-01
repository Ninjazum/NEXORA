// Phase 3 unit tests: pricing math, support classification and templates, Shopify webhook signatures.
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexora-unit-co-"));
process.env.NEXORA_DATA_DIR = dir;
process.env.NEXORA_MASTER_KEY_FILE = path.join(dir, "master.key");
process.env.NEXORA_FX_RATES ||= "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162";

const pricing = await import("../../server/commerce/pricing.js");
const support = await import("../../server/commerce/support.js");
const { verifyShopifyHmac } = await import("../../server/commerce/webhooks.js");

const product = { name: "LED Sunset Lamp", supplierCost: 8, shippingCost: 3, sellPrice: 29.99, adCostPerSale: 6, returnRatePct: 3, supplier: { cost: 6.2, shipping: 3.9, name: "Sunset Projection Lamp" } };
const RULES = { targetMarginPct: 25, vatPct: 20, ending: ".99", competitorCapPct: 15, minPrice: 9.99, maxPrice: 199, minDiffPct: 2 };

describe("pricing", () => {
  test("price for margin reaches the target, using the real supplier cost", () => {
    const raw = pricing.priceForMargin(product, 25, RULES);
    assert.ok(Math.abs(pricing.profitAt(product, raw, RULES).marginPct - 25) < 0.05);
    const s = pricing.suggestPrice(product, RULES, { competitor: null });
    assert.match(s.price.toFixed(2), /\.99$/);
    assert.ok(s.marginPct >= 25, "rounding goes up, so the target still holds");
  });

  test("rounding endings always round up", () => {
    assert.equal(pricing.roundTo(23.1, ".99"), 23.99);
    assert.equal(pricing.roundTo(23.99, ".99"), 23.99);
    assert.equal(pricing.roundTo(24.0, ".95"), 24.95);
    assert.equal(pricing.roundTo(24.2, ".00"), 25);
  });

  test("competitor cap and price bounds", () => {
    const s = pricing.suggestPrice(product, { ...RULES, targetMarginPct: 60 }, { competitor: { median: 30, count: 4 } });
    assert.ok(s.price <= 30 * 1.15, `capped: ${s.price}`);
    assert.ok(s.notes.some((n) => /конкуренцията/.test(n)));
    assert.equal(pricing.suggestPrice(product, { ...RULES, maxPrice: 20 }, { competitor: null }).price, 20);
    assert.equal(pricing.suggestPrice({ ...product, supplier: { cost: 4000, shipping: 0 } }, RULES, { competitor: null }).price, null, "an impossible target is reported, not invented");
  });
});

describe("support", () => {
  test("classification (BG and EN), most serious first", () => {
    assert.equal(support.classify("Здравейте, къде е пратката ми?"), "tracking");
    assert.equal(support.classify("Where is my order #1001"), "tracking");
    assert.equal(support.classify("Продуктът пристигна счупен"), "damaged");
    assert.equal(support.classify("Искам да си върна парите"), "refund");
    assert.equal(support.classify("I want to return it"), "return");
    assert.equal(support.classify("Моля, откажете поръчката"), "cancel");
    assert.equal(support.classify("Благодаря!"), "other");
  });

  test("tracking template uses only real facts", () => {
    const t = { name: "Иван Петров" };
    assert.match(support.trackingTemplate(t, null), /номера на поръчката/);
    const shipped = support.trackingTemplate(t, { number: "#1001", placed: "2026-11-20", cancelled: false, tracking: [{ number: "YT123", company: "YunExpress", url: "https://t/YT123" }] });
    assert.match(shipped, /Здравейте, Иван/);
    assert.match(shipped, /YT123/);
    const waiting = support.trackingTemplate(t, { number: "#1002", placed: "2026-11-27", cancelled: false, tracking: [] });
    assert.doesNotMatch(waiting, /\d{2,}\s*дни/, "no invented delivery promise");
  });
});

describe("shopify webhook signature", () => {
  test("valid / tampered / missing", () => {
    const body = Buffer.from(JSON.stringify({ id: 1 }));
    const sig = crypto.createHmac("sha256", "s3cret").update(body).digest("base64");
    assert.equal(verifyShopifyHmac(body, sig, "s3cret"), true);
    assert.equal(verifyShopifyHmac(Buffer.from(JSON.stringify({ id: 2 })), sig, "s3cret"), false);
    assert.equal(verifyShopifyHmac(body, sig, "other"), false);
    assert.equal(verifyShopifyHmac(body, "", "s3cret"), false);
    assert.equal(verifyShopifyHmac(body, sig, null), false);
    assert.equal(verifyShopifyHmac(body, "not-base64!!", "s3cret"), false);
  });
});

test.after(() => {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
});
