// Test helpers: start NEXORA on a throwaway data folder, log in, and mock Shopify / CJ / competitor stores.
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** Listen on a port the OS picks (no collisions between test files or with lingering processes). */
export async function listenFree(server) {
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  return server.address().port;
}

export function tempDir(prefix = "nexora-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

/** Start the real server in a child process. Returns a client that is already logged in (unless login:false). */
export async function startServer({ env = {}, login = true, password = "test-password-123", dir: reuseDir = null } = {}) {
  const dir = reuseDir || tempDir(); // reuseDir: restart on the same data (crash / restart tests)
  const child = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", path.join(ROOT, "server", "index.js")], {
    cwd: dir,
    env: { ...Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|HOME|USERPROFILE|TEMP|TMP|TMPDIR|SYSTEMROOT|WINDIR|COMSPEC|PATHEXT|LOCALAPPDATA|LANG|TZ)$/i.test(key))),
      GEMINI_API_KEY: "", ANTHROPIC_AUTH_TOKEN: "", PORT: "0", NEXORA_DATA_DIR: dir, NEXORA_MASTER_KEY_FILE: path.join(dir, "master.key"), NEXORA_BACKUP_DIR: path.join(dir, "backups"), NEXORA_FX_RATES: "USD=1.08,GBP=0.85,BGN=1.95583,JPY=162", ANTHROPIC_API_KEY: "", NEXORA_GEMINI_RPM: "1000", NEXORA_GEMINI_RPD: "100000", DISCORD_BOT_TOKEN: "", TELEGRAM_BOT_TOKEN: "", ...env },
  });
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  // the server prints its real address once it listens
  let port = null;
  for (let i = 0; i < 100 && !port; i++) {
    port = Number(out.match(/online на http:\/\/localhost:(\d+)/)?.[1]) || null;
    if (!port) await sleep(100);
  }
  if (!port) throw new Error(`server did not start:
${out}`);
  const base = `http://127.0.0.1:${port}`;
  let cookie = "";
  const raw = async (method, url, body, { headers = {}, csrf = true } = {}) => {
    const r = await fetch(base + url, {
      method,
      headers: { "content-type": "application/json", ...(cookie ? { cookie } : {}), ...(csrf ? { "x-nexora": "1" } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = r.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await r.text();
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      json = text;
    }
    return { status: r.status, body: json };
  };
  const client = {
    base, port, dir, child,
    get cookie() { return cookie; },
    set cookie(v) { cookie = v; },
    call: raw,
    log: () => out,
    async stop({ keep = false } = {}) {
      // wait for the real end: the server finishes its jobs and saves first, so its data folder must still be there
      if (child.exitCode === null && child.signalCode === null) {
        const exited = new Promise((r) => child.once("exit", r));
        child.kill();
        const ok = await Promise.race([exited.then(() => true), new Promise((r) => setTimeout(() => r(false), 40_000).unref())]);
        if (!ok) {
          child.kill("SIGKILL");
          await exited;
          throw new Error(`server did not stop within 40 s:\n${out.slice(-3000)}`);
        }
      }
      if (!keep) try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
  if (login) {
    const r = reuseDir ? await raw("POST", "/api/auth/login", { password }) : await raw("POST", "/api/auth/setup", { password });
    if (r.status !== 200) throw new Error(`${reuseDir ? "login" : "setup"} failed: ${JSON.stringify(r.body)}`);
  }
  return client;
}

/** Wait until fn() returns truthy (polling). */
export async function until(fn, { timeout = 8000, every = 150 } = {}) {
  const t0 = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - t0 > timeout) throw new Error("timeout waiting for condition");
    await sleep(every);
  }
}

// ── mock services ────────────────────────────────────────────

const json = (res, code, body) => {
  res.writeHead(code, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

/** One HTTP server playing Shopify Admin GraphQL, CJ Dropshipping API v2 and a competitor Shopify storefront. */
export async function startCommerceMock() {
  const seen = { cjOrders: [], productSet: null, fulfil: null, gql: 0, prices: [], statuses: [], webhooks: [], refunds: [], fulfils: [] };
  const order = (id, name, { paid = true, total = "35.99", tax = "6.00", ageMin = 60 } = {}) => ({
    id: `gid://shopify/Order/${id}`, name, createdAt: new Date(Date.now() - ageMin * 60_000).toISOString(), processedAt: new Date().toISOString(), cancelledAt: null,
    displayFinancialStatus: paid ? "PAID" : "PENDING", displayFulfillmentStatus: "UNFULFILLED", currencyCode: "EUR",
    totalPriceSet: { shopMoney: { amount: total } }, subtotalPriceSet: { shopMoney: { amount: total } }, totalShippingPriceSet: { shopMoney: { amount: "0" } },
    totalTaxSet: { shopMoney: { amount: tax } }, totalRefundedSet: { shopMoney: { amount: "0" } }, totalDiscountsSet: { shopMoney: { amount: "0" } },
    lineItems: { nodes: [{ id: `li${id}`, title: "LED Sunset Lamp", quantity: 1, sku: "NX-SKU", variant: { id: "gid://shopify/ProductVariant/77" }, product: { id: "gid://shopify/Product/55" }, originalUnitPriceSet: { shopMoney: { amount: "29.99" } } }] },
    fulfillments: [],
  });
  const state = { scopes: ["write_products", "read_orders", "read_inventory", "write_merchant_managed_fulfillment_orders"], productStatus: "ACTIVE", price: "29.99", stock: 500, cjDetail: { orderStatus: "SHIPPED", trackNumber: "YT123", logisticName: "YunExpress" }, webhooks: [], refundable: 29.99, orders: [order(1001, "#1001")], catalog: [{ id: 1, title: "LED Sunset Lamp Projector", handle: "lamp", product_type: "Home", vendor: "X", tags: "", created_at: new Date().toISOString(), published_at: new Date().toISOString(), variants: [{ price: "34.99", available: true }], images: [] }] };
  const server = http.createServer((req, res) => {
    let b = "";
    req.on("data", (c) => (b += c));
    req.on("end", () => {
      const u = new URL(req.url, "http://x");
      if (u.pathname === "/admin/oauth/access_token") return json(res, 200, { access_token: "shpat_cc", expires_in: 86399 });
      if (u.pathname.endsWith("/graphql.json")) {
        if (!["shpat_test", "shpat_cc"].includes(req.headers["x-shopify-access-token"])) return json(res, 401, { errors: "bad" });
        seen.gql++;
        const { query, variables } = JSON.parse(b);
        if (query.includes("currentAppInstallation")) return json(res, 200, { data: { shop: { name: "Test Shop", currencyCode: "EUR" }, currentAppInstallation: { accessScopes: state.scopes.map((handle) => ({ handle })) } } });
        if (query.includes("shop {")) return json(res, 200, { data: { shop: { name: "Test Shop", myshopifyDomain: "t.myshopify.com", currencyCode: "EUR", primaryDomain: { url: "https://shop.example" } } } });
        if (query.includes("products(first")) return json(res, 200, { data: { products: { pageInfo: { hasNextPage: false }, nodes: [{ id: "gid://shopify/Product/55", title: "LED Sunset Lamp", handle: "led", status: state.productStatus, totalInventory: 0, onlineStoreUrl: null, updatedAt: new Date().toISOString(), productType: "Home", featuredMedia: null, variants: { nodes: [{ id: "gid://shopify/ProductVariant/77", sku: "NX-SKU", price: state.price, inventoryQuantity: 0 }] } }] } } });
        if (query.includes("orders(first")) return json(res, 200, { data: { orders: { pageInfo: { hasNextPage: false }, nodes: state.orders } } });
        if (query.includes("productSet(")) {
          seen.productSet = variables.input;
          return json(res, 200, { data: { productSet: { product: { id: "gid://shopify/Product/55", handle: "led", status: "DRAFT", onlineStoreUrl: null, variants: { nodes: [{ id: "gid://shopify/ProductVariant/77" }] } }, userErrors: [] } } });
        }
        if (query.includes("productVariantsBulkUpdate")) {
          seen.prices.push(variables);
          state.price = variables.variants[0].price;
          return json(res, 200, { data: { productVariantsBulkUpdate: { productVariants: [{ id: variables.variants[0].id, price: state.price }], userErrors: [] } } });
        }
        if (query.includes("productUpdate(")) {
          seen.statuses.push(variables.product);
          state.productStatus = variables.product.status;
          return json(res, 200, { data: { productUpdate: { product: { id: variables.product.id, status: state.productStatus }, userErrors: [] } } });
        }
        if (query.includes("webhookSubscriptions(first")) return json(res, 200, { data: { webhookSubscriptions: { nodes: state.webhooks } } });
        if (query.includes("webhookSubscriptionCreate")) {
          state.webhooks.push({ id: `wh${state.webhooks.length}`, topic: variables.topic, uri: variables.sub.uri });
          seen.webhooks.push(variables);
          return json(res, 200, { data: { webhookSubscriptionCreate: { webhookSubscription: { id: "w", topic: variables.topic, uri: variables.sub.uri }, userErrors: [] } } });
        }
        if (query.includes("suggestedRefund")) {
          const amount = (state.refundable * (variables.lines?.[0]?.quantity ?? 1)).toFixed(2);
          return json(res, 200, { data: { order: { id: variables.id, name: "#x", displayFinancialStatus: "PAID", suggestedRefund: { amountSet: { shopMoney: { amount, currencyCode: "EUR" } }, suggestedTransactions: [{ gateway: "shopify_payments", kind: "SUGGESTED_REFUND", amountSet: { shopMoney: { amount } }, parentTransaction: { id: "gid://shopify/OrderTransaction/9" } }] } } } });
        }
        if (query.includes("refundCreate")) {
          seen.refunds.push(variables.input);
          const amount = variables.input.transactions.reduce((a, t) => a + Number(t.amount), 0).toFixed(2);
          return json(res, 200, { data: { refundCreate: { refund: { id: `gid://shopify/Refund/${seen.refunds.length}`, totalRefundedSet: { shopMoney: { amount, currencyCode: "EUR" } } }, userErrors: [] } } });
        }
        if (query.includes("shippingAddress")) return json(res, 200, { data: { order: { id: variables.id, name: "#x", email: "c@example.com", phone: null, shippingAddress: { name: "Ivan Petrov", address1: "ul. Test 1", city: "Sofia", province: "Sofia", zip: "1000", country: "Bulgaria", countryCodeV2: "BG", phone: "+359888000000" } } } });
        if (query.includes("fulfillmentOrders")) return json(res, 200, { data: { order: { fulfillmentOrders: { nodes: [{ id: "gid://shopify/FulfillmentOrder/5", status: "OPEN" }] } } } });
        if (query.includes("fulfillmentCreate")) {
          seen.fulfil = variables.f;
          seen.fulfils.push(variables.f);
          return json(res, 200, { data: { fulfillmentCreate: { fulfillment: { id: "f1", status: "SUCCESS" }, userErrors: [] } } });
        }
        return json(res, 200, { errors: [{ message: "unknown query" }] });
      }
      const ok = (data) => json(res, 200, { code: 200, result: true, message: "Success", data });
      if (u.pathname === "/api2.0/v1/authentication/getAccessToken") return JSON.parse(b).apiKey === "CJ-KEY-1234567890" ? ok({ accessToken: "cj-token", accessTokenExpiryDate: new Date(Date.now() + 180 * 86400_000).toISOString(), refreshToken: "r" }) : json(res, 200, { code: 1600001, result: false, message: "Invalid API key" });
      if (u.pathname.startsWith("/api2.0/") && req.headers["cj-access-token"] !== "cj-token") return json(res, 200, { code: 1600001, result: false, message: "token invalid" });
      if (u.pathname === "/api2.0/v1/product/listV2") return ok({ totalRecords: 1, content: [{ productList: [{ id: "PID1", nameEn: "Sunset Projection Lamp", sku: "CJSKU1", bigImage: null, sellPrice: "6.20", oneCategoryName: "Home" }] }] });
      if (u.pathname === "/api2.0/v1/product/variant/query") return ok([{ vid: "VID1", variantSku: "CJSKU1-A", variantNameEn: "Gold", variantSellPrice: 6.2 }]);
      if (u.pathname === "/api2.0/v1/logistic/freightCalculate") return ok([{ logisticName: "CJPacket Ordinary", logisticPrice: 3.9, logisticAging: "8-15" }]);
      if (u.pathname === "/api2.0/v1/shopping/order/createOrderV2") {
        const body = JSON.parse(b);
        seen.cjOrders.push(body);
        return setTimeout(() => ok({ orderId: `CJ-${seen.cjOrders.length}`, orderStatus: "CREATED" }), 150); // slow on purpose: exposes double-order races
      }
      if (u.pathname === "/api2.0/v1/shopping/order/getOrderDetail") return ok(state.cjDetail);
      if (u.pathname === "/api2.0/v1/product/stock/queryByVid") return ok([{ vid: u.searchParams.get("vid"), areaEn: "China", countryCode: "CN", totalInventoryNum: state.stock }]);
      if (u.pathname === "/products.json") return json(res, 200, { products: u.searchParams.get("page") === "1" ? state.catalog : [] });
      json(res, 404, { error: "mock 404" });
    });
  });
  const port = await listenFree(server);
  return { url: `http://127.0.0.1:${port}`, port, seen, state, order, close: () => server.close() };
}

/** Research product linked to the mock Shopify product and the mock CJ variant (cost 6.2 + 3.9). */
export async function seedLinkedProduct(c, storeId) {
  const p = await c.call("POST", "/api/commerce/products", { product: { name: "LED Sunset Lamp", category: "Дом", supplierCost: 8.5, shippingCost: 2, sellPrice: 29.99, adCostPerSale: 7, demand: 90, competition: 30, wowFactor: 90, supplierRating: 4.6, shippingDays: 9 } });
  await c.call("POST", `/api/commerce/products/${p.body.id}/publish`, { storeId });
  await c.call("POST", `/api/commerce/products/${p.body.id}/supplier`, { supplier: { pid: "PID1", vid: "VID1", sku: "CJSKU1-A", name: "Gold", cost: 6.2, shipping: 3.9, logistic: "CJPacket Ordinary", maxDays: 15 } });
  return p.body.id;
}
