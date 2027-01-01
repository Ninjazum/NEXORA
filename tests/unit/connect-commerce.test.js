// Shopify and CJ against servers that behave like the real ones where it hurts: query cost limits, required idempotency
// keys, partly sent orders, the 60-day order window, one CJ request per second, tokens revoked early.
import { mockServer } from "../connection-env.js";
import { test, after, describe } from "node:test";
import assert from "node:assert/strict";

const day = 86400_000, iso = (d) => new Date(Date.now() - d * day).toISOString();
const m = (amount) => ({ shopMoney: { amount: String(amount), currencyCode: "EUR" } });
const order = (n, ago, items, more = false) => ({ id: `gid://shopify/Order/${n}`, name: `#${n}`, createdAt: iso(ago), processedAt: iso(ago), cancelledAt: null, displayFinancialStatus: "PAID", displayFulfillmentStatus: "PARTIALLY_FULFILLED", currencyCode: "EUR", totalPriceSet: m(30), subtotalPriceSet: m(30), totalShippingPriceSet: m(0), totalTaxSet: m(0), totalRefundedSet: m(0), totalDiscountsSet: m(0), lineItems: { pageInfo: { hasNextPage: more }, nodes: items }, fulfillments: [] });
const line = (id, quantity, currentQuantity, unfulfilledQuantity) => ({ id, title: id, quantity, currentQuantity, unfulfilledQuantity, sku: "S", variant: { id: "v1" }, product: { id: "p1" }, originalUnitPriceSet: m(10) });
const shop = { orders: [], sizes: [], refunds: [], updates: [], sets: 0, prices: [], scopes: ["write_products", "read_orders"], listed: 7 };
const shopify = await mockServer((r) => {
  const { query: q, variables: v } = r.json;
  const data = (d) => ({ data: d });
  if (q.includes("currentAppInstallation")) return data({ shop: { name: "S", currencyCode: "EUR" }, currentAppInstallation: { accessScopes: shop.scopes.map((handle) => ({ handle })) } });
  if (q.includes("shop {")) return data({ shop: { name: "S", currencyCode: "EUR", primaryDomain: { url: "https://s.example" } } });
  if (q.includes("products(first")) {
    shop.sizes.push(v.first);
    if (v.first > 30) return { errors: [{ message: "Query cost is 1402, which exceeds the single query max cost limit (1000).", extensions: { code: "MAX_COST_EXCEEDED" } }] };
    const at = Number(v.after || 0), end = Math.min(shop.listed, at + 3);
    return data({ products: { pageInfo: { hasNextPage: end < shop.listed, endCursor: String(end) }, nodes: Array.from({ length: end - at }, (_, i) => ({ id: `p${at + i}`, title: `P${at + i}`, variants: { nodes: [] } })) } });
  }
  if (q.includes("orders(first")) return data({ orders: { pageInfo: { hasNextPage: false }, nodes: shop.orders } });
  if (q.includes("suggestedRefund")) return data({ order: { suggestedRefund: { amountSet: m(10), suggestedTransactions: [{ gateway: "g", kind: "SUGGESTED_REFUND", amountSet: m(10), parentTransaction: { id: "t1" } }] } } });
  if (q.includes("refundCreate")) {
    if (!/@idempotent\(key: \$key\)/.test(q) || !v.key) return { errors: [{ message: "The @idempotent directive is required for this mutation but was not provided." }] };
    shop.refunds.push(v.key);
    return data({ refundCreate: { refund: { id: "r1", totalRefundedSet: m(10) }, userErrors: [] } });
  }
  if (q.includes("productSet(")) return shop.sets++, data({ productSet: { product: { id: "gid://shopify/Product/1", handle: "h", status: "DRAFT", variants: { nodes: [{ id: "v1" }] } }, userErrors: [] } });
  if (q.includes("productUpdate(")) return shop.updates.push(v.product), data({ productUpdate: { product: { id: v.product.id, handle: "h", status: "ACTIVE", variants: { nodes: [{ id: "v1" }] } }, userErrors: [] } });
  if (q.includes("productVariantsBulkUpdate")) return shop.prices.push(v.variants), data({ productVariantsBulkUpdate: { productVariants: [], userErrors: [] } });
  return { errors: [{ message: "unknown query" }] };
});

const cj = { token: "t1", logins: 0, times: [], orders: [], fail: [] };
const cjServer = await mockServer((r) => {
  cj.times.push(Date.now());
  const ok = (data) => ({ code: 200, result: true, data }), bad = (code) => ({ code, result: false, message: `error ${code}` });
  if (r.path.endsWith("getAccessToken")) return cj.logins++, ok({ accessToken: cj.token, accessTokenExpiryDate: new Date(Date.now() + 180 * day).toISOString() });
  if (cj.fail.length) {
    const f = cj.fail.shift();
    return f === 502 ? { status: 502 } : bad(f);
  }
  if (r.headers["cj-access-token"] !== cj.token) return bad(1600001);
  if (r.path.endsWith("createOrderV2")) return cj.orders.push(r.json), ok({ orderId: "CJ1", orderStatus: "CREATED" });
  return ok([]);
});
Object.assign(process.env, { NEXORA_SHOPIFY_MOCK: shopify.url, NEXORA_CJ_MOCK: cjServer.url, NEXORA_CJ_INTERVAL_MS: "60" });
const S = await import("../../server/commerce/shopify.js");
const ops = await import("../../server/commerce/shopify-ops.js");
const C = await import("../../server/commerce/suppliers.js");
const { profitReport, productEconomics } = await import("../../server/commerce/insights.js");
const { supplierPlan, supplierOrderNumber } = await import("../../server/autopilot.js");
after(() => {
  shopify.close();
  cjServer.close();
  setTimeout(() => process.exit(), 200).unref();
});

describe("Shopify", () => {
  let id;
  test("connecting names the missing permissions", async () => {
    const s = await S.connectStore({ domain: "test.myshopify.com", mode: "token", token: "shpat_" + "0".repeat(32) });
    id = s.id;
    assert.ok(s.missingScopes.includes("write_merchant_managed_fulfillment_orders"));
    assert.ok(!s.missingScopes.includes("read_products"), "write_products includes reading");
    while (!S.listStores()[0].lastSync) await new Promise((r) => setTimeout(r, 10)); // the first sync runs in the background
  });
  test("a page above the cost limit is asked again smaller, and every product arrives once", async () => {
    shop.sizes.length = 0;
    await S.syncStore(id);
    assert.deepEqual(shop.sizes.slice(0, 3), [100, 50, 25]);
    assert.deepEqual(S.getStoreProducts(id).map((p) => p.title), ["P0", "P1", "P2", "P3", "P4", "P5", "P6"]);
  });
  test("only what is still to be sent goes to the supplier", async () => {
    shop.orders = [order(1, 1, [line("sent", 2, 2, 0), line("one left", 3, 2, 1)]), order(2, 2, [line("a", 1, 1, 1)], true)];
    await S.syncStore(id);
    const [a, b] = S.getStoreOrders(id);
    assert.deepEqual(a.items.map((i) => i.toSend), [0, 1]);
    assert.equal(b.moreItems, true);
    assert.deepEqual(supplierPlan(a).missing, ["one left"], "a line that is already sent needs no supplier");
  });
  test("orders that left Shopify's 60-day window stay known with their supplier order", async () => {
    shop.orders = [order(1, 1, []), order(3, 58, [])];
    await S.syncStore(id);
    S.setOrderSupplier(id, "gid://shopify/Order/3", { orderId: "CJ-OLD" });
    const old = S.getStoreOrders(id).find((o) => o.name === "#3");
    old.createdAt = iso(62);
    shop.orders = [order(1, 1, [])];
    await S.syncStore(id);
    assert.equal(S.getStoreOrders(id).find((o) => o.name === "#3")?.supplier.orderId, "CJ-OLD");
    old.createdAt = iso(5); // recent and gone = deleted in Shopify
    await S.syncStore(id);
    assert.equal(S.getStoreOrders(id).length, 1);
  });
  test("a refund carries a key that is the same for the same refund only", async () => {
    const refund = (note) => ops.createRefund(id, "gid://shopify/Order/1", [{ lineItemId: "l1", quantity: 1 }], { maxAmount: 10, note });
    await refund("RMA-1");
    await refund("RMA-1");
    await refund("RMA-2");
    assert.equal(shop.refunds[0], shop.refunds[1]);
    assert.notEqual(shop.refunds[0], shop.refunds[2]);
    assert.match(shop.refunds[0], /^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-a[0-9a-f]{3}-[0-9a-f]{12}$/);
  });
  test("publishing a linked product again leaves a live listing live", async () => {
    const product = { id: "x", name: "Lamp", sellPrice: 20, notes: "n" };
    const first = await S.publishProduct(id, product);
    const again = await S.publishProduct(id, { ...product, sellPrice: 25, shopify: first });
    assert.equal(shop.sets, 1);
    assert.equal(again.status, "ACTIVE");
    assert.deepEqual(Object.keys(shop.updates[0]).sort(), ["descriptionHtml", "id", "title"], "no status, tags or variants");
    assert.equal(shop.prices[0][0].price, "25.00");
  });

  describe("what an order really brings in", () => {
    const product = { id: "x", shopify: { variantId: "v1" }, supplierCost: 2, shippingCost: 0 };
    const other = (price) => ({ ...line("other", 1, 1, 1), variant: { id: "v2" }, product: { id: "p2" }, originalUnitPriceSet: m(price) });
    // VAT 20 % is inside the prices unless an amount says otherwise
    const sold = async (items, amounts) => {
      shop.orders = [{ ...order(9, 1, items), ...Object.fromEntries(Object.entries(amounts).map(([k, v]) => [k, m(v)])) }];
      await S.syncStore(id);
      return { all: profitReport().revenue, product: productEconomics(product, Date.now() - 5 * day) };
    };
    const vat = { totalPriceSet: 120, subtotalPriceSet: 120, totalTaxSet: 20 };
    test("a full refund leaves nothing, not minus the VAT", async () => {
      const r = await sold([line("a", 12, 0, 0)], { ...vat, totalRefundedSet: 120 });
      assert.equal(r.all, 0);
      assert.equal(r.product.revenue, 0);
    });
    test("half refunded = half of the net revenue", async () => {
      const r = await sold([line("a", 12, 6, 0)], { ...vat, totalRefundedSet: 60 });
      assert.equal(r.all, 50);
      assert.equal(r.product.revenue, 50);
    });
    test("a discount code lowers the product's revenue, split by line value", async () => {
      // list prices 120 + 120, half off: 120 paid, of which 60 for each product
      const r = await sold([line("a", 12, 12, 12), other(120)], { ...vat, totalDiscountsSet: 120 });
      assert.equal(r.all, 100);
      assert.equal(r.product.revenue, 50);
      assert.equal(r.product.fees, +((120 * 0.029 + 0.3) / 2).toFixed(2), "half of the order's payment fee");
    });
    test("tax added on top of the price is not taken off twice", async () => {
      const r = await sold([line("a", 10, 10, 10)], { totalPriceSet: 115, subtotalPriceSet: 100, totalShippingPriceSet: 5, totalTaxSet: 10 });
      assert.equal(r.all, 105);
      assert.equal(r.product.revenue, 100);
    });
  });
});

describe("CJdropshipping", () => {
  const address = { countryCodeV2: "BG", country: "Bulgaria", city: "Sofia", address1: "ul. Test 1", zip: "1000", name: "Test" };
  const send = () => C.createSupplierOrder({ orderNumber: "#1-1", address, lines: [{ vid: "V", quantity: 1 }], logisticName: "L" });
  test("calls made together go out one at a time with the gap CJ asks for", async () => {
    await C.connectCj("CJ-KEY-1234567890");
    cj.times.length = 0;
    await Promise.all([1, 2, 3, 4].map(() => C.variantStock("V")));
    const gaps = cj.times.slice(1).map((t, i) => t - cj.times[i]);
    assert.equal(gaps.length, 3);
    assert.ok(gaps.every((g) => g >= 45), gaps.join());
  });
  test("too fast → waits and repeats; a token revoked early → one new login", async () => {
    cj.fail = [1600200, 1600200];
    assert.ok(await C.variantStock("V"));
    const before = cj.logins;
    cj.token = "t2";
    assert.ok(await C.variantStock("V"));
    assert.equal(cj.logins, before + 1);
  });
  test("an order is never repeated after an unclear failure", async () => {
    cj.orders.length = 0;
    cj.fail = [502];
    cj.times.length = 0;
    await assert.rejects(send(), /502/);
    assert.equal(cj.times.length, 1);
    cj.fail = [16900500];
    await assert.rejects(send(), /дневните точки/);
    assert.equal((await send()).orderId, "CJ1");
    assert.equal(cj.orders.length, 1);
    assert.equal(cj.orders[0].payType, 3, "created, not paid");
  });
  test("the same order name in two stores gives two numbers", () => {
    assert.equal(supplierOrderNumber({ name: "#1001", id: "gid://shopify/Order/5551" }), "#1001-5551");
    assert.notEqual(supplierOrderNumber({ name: "#1001", id: "gid://shopify/Order/1" }), supplierOrderNumber({ name: "#1001", id: "gid://shopify/Order/2" }));
  });
});
