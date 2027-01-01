// Shopify connector (GraphQL Admin API).
// Two ways to authenticate, both stored only in data/ on this machine:
//   • Admin API access token (shpat_…) from a legacy custom app created in the Shopify admin
//   • Client ID + secret of an app from the Shopify Dev Dashboard → client-credentials grant (token valid 24 h, renewed automatically)
// Customer addresses are protected data: the regular sync never asks for them; they are fetched for one order only when you send it to a supplier.
import crypto from "node:crypto";
import { jsonFile } from "../jsonfile.js";
import { bus, log } from "../bus.js";
import { secrets } from "./secrets.js";
import { audit } from "../audit.js";
import { BASE, convert } from "../core/money.js";

export const SHOPIFY_API_VERSION = process.env.SHOPIFY_API_VERSION || "2026-10";
export const REQUIRED_SCOPES = ["read_products", "write_products", "read_orders", "read_inventory", "read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders"];

const db = jsonFile("shopify.json", { stores: [], products: {}, orders: {} });
export const shopifyDb = () => db; // for shopify-ops.js (Phase 3 write operations)
export const OPTIONAL_SCOPES = ["write_orders"]; // only for refunds from the Returns screen

// Tests point this at a local mock; in normal use it is https://<store>.myshopify.com
const shopUrl = (domain) => process.env.NEXORA_SHOPIFY_MOCK || `https://${domain}`;

const tokenCache = new Map(); // storeId → { token, expiresAt }

const normDomain = (d) => String(d || "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "");

export function listStores() {
  return db.get().stores.map((s) => ({
    ...s,
    auth: secrets.get().stores[s.id]?.mode ?? null,
    products: (db.get().products[s.id] || []).length,
    orders: (db.get().orders[s.id] || []).length,
  }));
}
export const getStoreProducts = (id) => db.get().products[id] || [];
export const getStoreOrders = (id) => db.get().orders[id] || [];
export const allOrders = () => db.get().stores.flatMap((s) => (db.get().orders[s.id] || []).map((o) => ({ ...o, storeId: s.id, storeName: s.name, currency: o.currency || s.currency })));

async function accessToken(storeId) {
  const sec = secrets.get().stores[storeId];
  const store = db.get().stores.find((s) => s.id === storeId);
  if (!sec || !store) throw new Error("Магазинът не е свързан.");
  if (sec.mode === "token") return sec.token;
  const cached = tokenCache.get(storeId);
  if (cached && cached.expiresAt > Date.now() + 5 * 60_000) return cached.token;
  const res = await fetch(`${shopUrl(store.domain)}/admin/oauth/access_token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({ grant_type: "client_credentials", client_id: sec.clientId, client_secret: sec.clientSecret }),
    signal: AbortSignal.timeout(15000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) {
    const hint = /shop_not_permitted/.test(JSON.stringify(data)) ? " Приложението и магазинът трябва да са в една Shopify организация." : "";
    throw new Error(`Shopify отказа токен (${res.status}): ${data.error_description || data.error || JSON.stringify(data).slice(0, 160)}.${hint}`);
  }
  tokenCache.set(storeId, { token: data.access_token, expiresAt: Date.now() + (Number(data.expires_in) || 86399) * 1000 });
  return data.access_token;
}

/** One GraphQL call with throttle-aware retries. */
export async function gql(storeId, query, variables = {}, { retries = 3 } = {}) {
  const store = db.get().stores.find((s) => s.id === storeId);
  if (!store) throw new Error("Няма такъв магазин.");
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${shopUrl(store.domain)}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "content-type": "application/json", "X-Shopify-Access-Token": await accessToken(storeId) },
      body: JSON.stringify({ query, variables }),
      signal: AbortSignal.timeout(30000),
    });
    if (res.status === 401 || res.status === 403) {
      tokenCache.delete(storeId);
      throw new Error(`Shopify ${res.status}: невалиден токен или липсващи права (${REQUIRED_SCOPES.join(", ")}).`);
    }
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= retries) throw new Error(`Shopify ${res.status} след ${retries} опита.`);
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
      continue;
    }
    const body = await res.json();
    const throttled = body.errors?.some((e) => e.extensions?.code === "THROTTLED");
    if (throttled && attempt < retries) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    if (body.errors?.length) {
      const err = new Error(`Shopify: ${body.errors.map((e) => e.message).join("; ").slice(0, 400)}`);
      err.accessDenied = body.errors.some((e) => e.extensions?.code === "ACCESS_DENIED" || /access denied|protected customer data/i.test(e.message));
      throw err;
    }
    return body.data;
  }
}

// ── connect / disconnect ─────────────────────────────────────

export async function connectStore({ domain, mode, token, clientId, clientSecret }) {
  domain = normDomain(domain);
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(domain)) throw new Error("Въведи адреса във вида твоят-магазин.myshopify.com (не собствения домейн).");
  if (mode === "token" && !/^shp(at|ca|ss)_/.test(String(token || "").trim())) throw new Error("Admin API токенът започва с shpat_.");
  if (mode === "client" && (!clientId || !clientSecret)) throw new Error("Нужни са Client ID и Client secret.");
  const st = db.get();
  let store = st.stores.find((s) => s.domain === domain);
  const isNew = !store;
  if (!store) {
    store = { id: crypto.randomUUID().slice(0, 8), domain, name: domain, currency: null, status: "connecting", connectedAt: Date.now() };
    st.stores.push(store);
  }
  const keepWh = secrets.get().stores[store.id]?.webhookSecret ?? null; // reconnecting keeps the webhook signing secret
  secrets.get().stores[store.id] = { ...(mode === "token" ? { mode, token: String(token).trim() } : { mode: "client", clientId: String(clientId).trim(), clientSecret: String(clientSecret).trim() }), ...(keepWh ? { webhookSecret: keepWh } : {}) };
  secrets.save();
  tokenCache.delete(store.id);
  try {
    const d = await gql(store.id, `{ shop { name myshopifyDomain currencyCode primaryDomain { url } } }`);
    Object.assign(store, { name: d.shop.name, currency: d.shop.currencyCode, url: d.shop.primaryDomain?.url, status: "ok", error: null });
    db.save();
    log("ok", "shopify", `Свързан магазин ${store.name} (${domain})`);
    audit("info", "credentials", `Shopify достъп за ${domain} е записан (${mode === "token" ? "токен" : "client credentials"})`);
    syncStore(store.id).catch(() => {});
    return store;
  } catch (err) {
    if (isNew) {
      st.stores = st.stores.filter((s) => s.id !== store.id);
      delete secrets.get().stores[store.id];
      secrets.save();
    }
    db.save();
    throw err;
  }
}

export function disconnectStore(id) {
  const st = db.get();
  st.stores = st.stores.filter((s) => s.id !== id);
  delete st.products[id];
  delete st.orders[id];
  delete secrets.get().stores[id];
  secrets.save();
  db.save();
  tokenCache.delete(id);
}

// ── sync ─────────────────────────────────────────────────────

const money = (set) => Number(set?.shopMoney?.amount ?? 0);

async function paginate(storeId, query, path, variables = {}, maxPages = 10) {
  const out = [];
  let after = null;
  for (let i = 0; i < maxPages; i++) {
    const data = await gql(storeId, query, { ...variables, after });
    const conn = path.split(".").reduce((o, k) => o?.[k], data);
    out.push(...conn.nodes);
    if (!conn.pageInfo.hasNextPage) break;
    after = conn.pageInfo.endCursor;
  }
  return out;
}

const PRODUCTS_Q = `query($after: String) { products(first: 100, after: $after, sortKey: UPDATED_AT, reverse: true) {
  pageInfo { hasNextPage endCursor }
  nodes { id title handle status totalInventory onlineStoreUrl updatedAt productType
    featuredMedia { preview { image { url } } }
    variants(first: 10) { nodes { id sku price inventoryQuantity } } } } }`;

const ORDERS_Q = `query($after: String, $q: String) { orders(first: 100, after: $after, sortKey: PROCESSED_AT, reverse: true, query: $q) {
  pageInfo { hasNextPage endCursor }
  nodes { id name createdAt processedAt cancelledAt displayFinancialStatus displayFulfillmentStatus currencyCode
    totalPriceSet { shopMoney { amount } } subtotalPriceSet { shopMoney { amount } } totalShippingPriceSet { shopMoney { amount } }
    totalTaxSet { shopMoney { amount } } totalRefundedSet { shopMoney { amount } } totalDiscountsSet { shopMoney { amount } }
    lineItems(first: 30) { nodes { id title quantity sku variant { id } product { id } originalUnitPriceSet { shopMoney { amount } } } }
    fulfillments(first: 5) { status trackingInfo { number company url } } } } }`;

export async function syncStore(id, { days = 90 } = {}) {
  const st = db.get();
  const store = st.stores.find((s) => s.id === id);
  if (!store) throw new Error("Няма такъв магазин.");
  try {
    const products = await paginate(id, PRODUCTS_Q, "products");
    st.products[id] = products.map((p) => ({
      id: p.id,
      title: p.title,
      handle: p.handle,
      status: p.status,
      type: p.productType,
      inventory: p.totalInventory,
      url: p.onlineStoreUrl,
      image: p.featuredMedia?.preview?.image?.url ?? null,
      updatedAt: p.updatedAt,
      variants: p.variants.nodes.map((v) => ({ id: v.id, sku: v.sku, price: Number(v.price), inventory: v.inventoryQuantity })),
    }));

    const since = new Date(Date.now() - days * 86400_000).toISOString().slice(0, 10);
    const raw = await paginate(id, ORDERS_Q, "orders", { q: `created_at:>=${since}` });
    const prev = new Map((st.orders[id] || []).map((o) => [o.id, o]));
    const orders = raw.map((o) => {
      const old = prev.get(o.id);
      return {
        id: o.id,
        name: o.name,
        createdAt: o.createdAt,
        cancelled: Boolean(o.cancelledAt),
        financial: o.displayFinancialStatus,
        fulfillment: o.displayFulfillmentStatus,
        currency: o.currencyCode,
        total: money(o.totalPriceSet),
        subtotal: money(o.subtotalPriceSet),
        shipping: money(o.totalShippingPriceSet),
        tax: money(o.totalTaxSet),
        refunded: money(o.totalRefundedSet),
        discounts: money(o.totalDiscountsSet),
        items: o.lineItems.nodes.map((li) => ({ id: li.id, title: li.title, quantity: li.quantity, sku: li.sku, variantId: li.variant?.id ?? null, productId: li.product?.id ?? null, price: money(li.originalUnitPriceSet) })),
        tracking: o.fulfillments.flatMap((f) => f.trackingInfo).filter((t) => t?.number),
        supplier: old?.supplier ?? null, // our CJ order link survives re-syncs
      };
    });
    const fresh = orders.filter((o) => !prev.has(o.id) && prev.size > 0);
    st.orders[id] = orders;
    Object.assign(store, { status: "ok", error: null, lastSync: Date.now() });
    db.save();
    for (const o of fresh.slice(0, 10)) {
      bus.emit("commerce.event", { kind: "order", title: `🛒 Нова поръчка ${o.name} · ${o.total.toFixed(2)} ${o.currency}`, text: `${store.name} · ${o.items.map((i) => `${i.quantity}× ${i.title}`).join(", ").slice(0, 300)}` });
    }
    bus.emit("commerce.changed", "shopify");
    return { products: st.products[id].length, orders: orders.length, newOrders: fresh.length };
  } catch (err) {
    Object.assign(store, { status: "error", error: err.message, lastSync: Date.now() });
    db.save();
    bus.emit("commerce.changed", "shopify");
    throw err;
  }
}

export async function syncAllStores() {
  for (const s of db.get().stores) await syncStore(s.id).catch((e) => log("warn", "shopify", `${s.name}: ${e.message}`));
}

// ── write operations (each one is triggered by a click in NEXORA) ──

const PRODUCT_SET_M = `mutation($input: ProductSetInput!, $synchronous: Boolean!) {
  productSet(input: $input, synchronous: $synchronous) {
    product { id handle status onlineStoreUrl variants(first: 1) { nodes { id } } }
    userErrors { field message code } } }`;

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
}

/** Creates (or updates, if already linked) the product in Shopify as a DRAFT — you publish it in Shopify after review. */
/** NEXORA prices are EUR; a store in another currency gets the converted price (rounded to .99). */
function storePrice(eur, cur) {
  if (!cur || cur === BASE) return Number(eur).toFixed(2);
  const v = convert(eur, BASE, cur);
  return (Math.ceil(v) - 0.01).toFixed(2);
}

export async function publishProduct(storeId, product) {
  const storeCur = db.get().stores.find((s) => s.id === storeId)?.currency || BASE;
  const copy = product.copy;
  const descriptionHtml = copy
    ? `<p>${escapeHtml(copy.description).replace(/\n+/g, "</p><p>")}</p><ul>${copy.bullets.map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`
    : `<p>${escapeHtml(product.notes || product.name)}</p>`;
  const sku = product.supplier?.sku || `NX-${product.id}`;
  const input = {
    title: copy?.title || product.name,
    descriptionHtml,
    vendor: "NEXORA",
    productType: product.category || "",
    status: "DRAFT",
    tags: ["nexora", product.category].filter(Boolean),
    productOptions: [{ name: "Title", position: 1, values: [{ name: "Default Title" }] }],
    variants: [{ optionValues: [{ optionName: "Title", name: "Default Title" }], price: storePrice(product.sellPrice, storeCur), sku }],
  };
  if (product.shopify?.productId && product.shopify.storeId === storeId) input.id = product.shopify.productId;
  if (product.supplier?.image && !input.id) input.files = [{ originalSource: product.supplier.image, contentType: "IMAGE", alt: product.name }];
  const d = await gql(storeId, PRODUCT_SET_M, { input, synchronous: true });
  const errs = d.productSet.userErrors;
  if (errs?.length) throw new Error("Shopify: " + errs.map((e) => `${(e.field || []).join(".")} ${e.message}`).join("; "));
  const p = d.productSet.product;
  const store = db.get().stores.find((s) => s.id === storeId);
  log("ok", "shopify", `${input.id ? "Обновен" : "Създаден"} продукт „${input.title}“ в ${store.name} (DRAFT)`);
  syncStore(storeId).catch(() => {});
  return { storeId, productId: p.id, variantId: p.variants.nodes[0]?.id ?? null, handle: p.handle, status: p.status, sku, adminUrl: `https://${store.domain}/admin/products/${p.id.split("/").pop()}`, publishedAt: Date.now() };
}

const ADDRESS_Q = `query($id: ID!) { order(id: $id) { id name email phone
  shippingAddress { name firstName lastName address1 address2 city province provinceCode zip country countryCodeV2 phone } } }`;

/** Protected customer data — fetched only for one order, only when sending it to a supplier. */
export async function orderAddress(storeId, orderId) {
  try {
    const d = await gql(storeId, ADDRESS_Q, { id: orderId });
    return d.order;
  } catch (err) {
    if (err.accessDenied) throw new Error("Приложението няма достъп до адреси на клиенти (protected customer data). Разреши го в настройките на приложението в Shopify.");
    throw err;
  }
}

const FO_Q = `query($id: ID!) { order(id: $id) { fulfillmentOrders(first: 10) { nodes { id status } } } }`;
const FULFILL_M = `mutation($f: FulfillmentInput!) { fulfillmentCreate(fulfillment: $f) { fulfillment { id status } userErrors { field message } } }`;

/** Marks the order fulfilled with tracking; Shopify e-mails the customer when notify is true. */
export async function addTracking(storeId, orderId, { number, company, url, notify = true }) {
  const d = await gql(storeId, FO_Q, { id: orderId });
  const open = d.order.fulfillmentOrders.nodes.filter((f) => ["OPEN", "IN_PROGRESS"].includes(f.status));
  if (!open.length) throw new Error("Няма отворени fulfillment orders — поръчката вероятно вече е изпълнена.");
  const r = await gql(storeId, FULFILL_M, {
    f: { lineItemsByFulfillmentOrder: open.map((f) => ({ fulfillmentOrderId: f.id })), notifyCustomer: notify, trackingInfo: { number, company, ...(url ? { url } : {}) } },
  });
  const errs = r.fulfillmentCreate.userErrors;
  if (errs?.length) throw new Error("Shopify: " + errs.map((e) => e.message).join("; "));
  log("ok", "shopify", `Tracking ${number} добавен към поръчка ${orderId.split("/").pop()}`);
  syncStore(storeId).catch(() => {});
  return r.fulfillmentCreate.fulfillment;
}

/** Remember which supplier order belongs to a Shopify order (kept across syncs). */
export function setOrderSupplier(storeId, orderId, supplier) {
  const o = (db.get().orders[storeId] || []).find((x) => x.id === orderId);
  if (!o) throw new Error("Поръчката не е намерена — синхронизирай магазина.");
  o.supplier = { ...(o.supplier || {}), ...supplier, updatedAt: Date.now() };
  db.save();
  bus.emit("commerce.changed", "orders");
  return o;
}


/** Read-only health check of a store (Production Validation): the shop answers, and which required scopes are missing. */
export async function shopifyProbe(storeId) {
  const d = await gql(storeId, `{ shop { name currencyCode } currentAppInstallation { accessScopes { handle } } }`);
  const have = new Set((d.currentAppInstallation?.accessScopes || []).map((x) => x.handle));
  const covers = (s) => have.has(s) || (s.startsWith("read_") && have.has(s.replace("read_", "write_")));
  return { name: d.shop.name, currency: d.shop.currencyCode, scopes: [...have], missing: REQUIRED_SCOPES.filter((s) => !covers(s)), missingOptional: OPTIONAL_SCOPES.filter((s) => !covers(s)) };
}
