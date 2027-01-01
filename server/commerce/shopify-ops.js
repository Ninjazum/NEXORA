// Phase 3 Shopify write operations: prices, taking listings off sale, webhook subscriptions, refunds.
// Every function here is called only from an Autopilot action (policy, budgets, idempotency, approvals)
// or from an explicit click — never directly by AI.
import crypto from "node:crypto";
import { bus, log } from "../bus.js";
import { audit } from "../audit.js";
import { gql, shopifyDb, syncStore } from "./shopify.js";

const db = () => shopifyDb();
export const storeById = (id) => db().get().stores.find((s) => s.id === id) || null;

const PRICE_M = `mutation($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
  productVariantsBulkUpdate(productId: $productId, variants: $variants) { productVariants { id price } userErrors { field message } } }`;

/** Change one variant's price (only through the action shopify.update_price). */
export async function updateVariantPrice(storeId, productId, variantId, price) {
  const d = await gql(storeId, PRICE_M, { productId, variants: [{ id: variantId, price: Number(price).toFixed(2) }] });
  const r = d?.productVariantsBulkUpdate;
  if (!r) throw new Error("Shopify върна неочакван отговор за цената.");
  if (r.userErrors?.length) throw new Error("Shopify: " + r.userErrors.map((e) => e.message).join("; "));
  const v = r.productVariants?.find((x) => x.id === variantId);
  if (!v) throw new Error("Shopify не потвърди новата цена.");
  const p = (db().get().products[storeId] || []).find((x) => x.id === productId);
  const pv = p?.variants.find((x) => x.id === variantId);
  if (pv) {
    pv.price = Number(v.price);
    db().save();
  }
  log("ok", "shopify", `Цена ${productId.split("/").pop()} → ${v.price}`);
  bus.emit("commerce.changed", "shopify");
  return { variantId, price: Number(v.price) };
}

const STATUS_M = `mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id status } userErrors { field message } } }`;

/** NEXORA only ever takes a listing OFF sale (supplier out of stock). Going live stays your decision in Shopify. */
const DESC_M = `mutation($product: ProductUpdateInput!) { productUpdate(product: $product) { product { id descriptionHtml } userErrors { field message } } }`;
/** Replace a product's description (HTML). Status is never touched. */
export async function updateDescription(storeId, productId, html) {
  const d = await gql(storeId, DESC_M, { product: { id: productId, descriptionHtml: html } });
  const r = d?.productUpdate;
  if (r?.userErrors?.length) throw new Error("Shopify: " + r.userErrors.map((e) => e.message).join("; "));
  if (!r?.product?.id) throw new Error("Shopify не потвърди промяната.");
  bus.emit("commerce.changed", "shopify");
  return { id: r.product.id, length: html.length };
}

export async function setProductStatus(storeId, productId, status) {
  if (!["DRAFT", "ARCHIVED"].includes(status)) throw new Error("NEXORA може само да сваля продукти от продажба (DRAFT/ARCHIVED).");
  const d = await gql(storeId, STATUS_M, { product: { id: productId, status } });
  const r = d?.productUpdate;
  if (r?.userErrors?.length) throw new Error("Shopify: " + r.userErrors.map((e) => e.message).join("; "));
  if (r?.product?.status !== status) throw new Error("Shopify не потвърди смяната на статуса.");
  const p = (db().get().products[storeId] || []).find((x) => x.id === productId);
  if (p) {
    p.status = status;
    db().save();
  }
  bus.emit("commerce.changed", "shopify");
  return r.product;
}

export const WEBHOOK_TOPICS = ["ORDERS_CREATE", "ORDERS_PAID", "ORDERS_UPDATED", "ORDERS_CANCELLED", "REFUNDS_CREATE", "PRODUCTS_UPDATE", "APP_UNINSTALLED"];
const WH_LIST_Q = `query { webhookSubscriptions(first: 50) { nodes { id topic uri } } }`;
const WH_CREATE_M = `mutation($topic: WebhookSubscriptionTopic!, $sub: WebhookSubscriptionInput!) {
  webhookSubscriptionCreate(topic: $topic, webhookSubscription: $sub) { webhookSubscription { id topic uri } userErrors { field message } } }`;

/** Subscribe the store to order/product events at <publicBase>/api/webhook/shopify/<storeId>. Existing ones are kept. */
export async function registerWebhooks(storeId, publicBase) {
  const base = String(publicBase || "").trim().replace(/\/+$/, "");
  if (!/^https:\/\/[^/\s]+$/.test(base)) throw new Error("Нужен е публичен HTTPS адрес (напр. от cloudflared тунел), без път.");
  const store = storeById(storeId);
  if (!store) throw new Error("Няма такъв магазин.");
  const uri = `${base}/api/webhook/shopify/${storeId}`;
  const existing = (await gql(storeId, WH_LIST_Q))?.webhookSubscriptions?.nodes ?? [];
  const out = [];
  for (const topic of WEBHOOK_TOPICS) {
    if (existing.some((w) => w.topic === topic && w.uri === uri)) {
      out.push({ topic, status: "exists" });
      continue;
    }
    const d = await gql(storeId, WH_CREATE_M, { topic, sub: { uri, format: "JSON" } });
    const errs = d?.webhookSubscriptionCreate?.userErrors ?? [];
    out.push(errs.length ? { topic, status: "error", error: errs.map((e) => e.message).join("; ") } : { topic, status: "created" });
  }
  store.webhooks = { ...(store.webhooks || {}), uri, registeredAt: Date.now(), topics: out };
  db().save();
  audit("info", "shopify", `Webhooks за ${store.name}: ${out.filter((x) => x.status !== "error").length}/${out.length} → ${uri}`);
  bus.emit("commerce.changed", "shopify");
  return store.webhooks;
}

export function markStore(storeId, patch) {
  const s = storeById(storeId);
  if (!s) return null;
  Object.assign(s, patch);
  db().save();
  bus.emit("commerce.changed", "shopify");
  return s;
}

const SUGGEST_Q = `query($id: ID!, $lines: [RefundLineItemInput!], $shipping: Boolean) { order(id: $id) {
  id name displayFinancialStatus
  suggestedRefund(refundLineItems: $lines, refundShipping: $shipping) {
    amountSet { shopMoney { amount currencyCode } }
    suggestedTransactions { gateway kind amountSet { shopMoney { amount } } parentTransaction { id } } } } }`;
// Since API version 2026-04 Shopify refuses a refund without an idempotency key. The key comes from the refund itself, so
// the same refund sent twice (a timeout, a retry) is paid out once.
const idemKey = (o) => {
  const h = crypto.createHash("sha256").update(JSON.stringify(o)).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const REFUND_M = `mutation($input: RefundInput!, $key: String!) { refundCreate(input: $input) @idempotent(key: $key) {
  refund { id totalRefundedSet { shopMoney { amount currencyCode } } } userErrors { field message } } }`;

/** What Shopify would refund for these line items (no side effects). */
export async function suggestRefund(storeId, orderId, lines, { shipping = false } = {}) {
  const d = await gql(storeId, SUGGEST_Q, { id: orderId, lines: lines.map((l) => ({ lineItemId: l.lineItemId, quantity: l.quantity })), shipping });
  const s = d?.order?.suggestedRefund;
  if (!s?.amountSet?.shopMoney) throw new Error("Shopify не върна предложение за възстановяване.");
  return {
    amount: Number(s.amountSet.shopMoney.amount),
    currency: s.amountSet.shopMoney.currencyCode,
    transactions: (s.suggestedTransactions || []).filter((t) => t.parentTransaction?.id).map((t) => ({ gateway: t.gateway, kind: t.kind, amount: Number(t.amountSet.shopMoney.amount), parentId: t.parentTransaction.id })),
  };
}

/** Refund through Shopify's own payment gateway — never more than `maxAmount` (what was approved). */
export async function createRefund(storeId, orderId, lines, { maxAmount, note, notify = true, shipping = false }) {
  const s = await suggestRefund(storeId, orderId, lines, { shipping });
  const permanent = (m) => Object.assign(new Error(m), { permanent: true });
  if (!(s.amount > 0)) throw permanent("Shopify не предлага сума за възстановяване (вече възстановено?).");
  if (s.amount > maxAmount + 0.009) throw permanent(`Shopify би възстановил ${s.amount} ${s.currency}, а одобреното е ${maxAmount}.`);
  if (!s.transactions.length) throw permanent("Няма транзакция, по която да се върнат парите (плащането не е минало през Shopify?).");
  const input = {
    orderId,
    note: String(note || "NEXORA").slice(0, 250),
    notify,
    refundLineItems: lines.map((l) => ({ lineItemId: l.lineItemId, quantity: l.quantity, restockType: "NO_RESTOCK" })),
    ...(shipping ? { shipping: { fullRefund: true } } : {}),
    transactions: s.transactions.map((t) => ({ orderId, gateway: t.gateway, kind: "REFUND", amount: t.amount.toFixed(2), parentId: t.parentId })),
  };
  const d = await gql(storeId, REFUND_M, { input, key: idemKey({ storeId, input }) });
  const r = d?.refundCreate;
  if (r?.userErrors?.length) throw new Error("Shopify: " + r.userErrors.map((e) => e.message).join("; "));
  if (!r?.refund?.id) throw new Error("Shopify не потвърди възстановяването.");
  const money = r.refund.totalRefundedSet.shopMoney;
  audit("warn", "shopify", `Възстановени ${money.amount} ${money.currencyCode} по поръчка ${orderId.split("/").pop()}`);
  syncStore(storeId).catch(() => {});
  return { refundId: r.refund.id, amount: Number(money.amount), currency: money.currencyCode };
}

const REFUNDS_Q = `query($id: ID!) { order(id: $id) { refunds(first: 50) { id note totalRefundedSet { shopMoney { amount currencyCode } } } } }`;
/** After a crash: did Shopify already record the refund for this return? (null = cannot tell) */
export async function findRefundByNote(storeId, orderId, note) {
  const d = await gql(storeId, REFUNDS_Q, { id: orderId });
  const list = d?.order?.refunds;
  if (!Array.isArray(list)) return null;
  const r = list.find((x) => String(x.note || "").includes(note));
  return r ? { refundId: r.id, amount: Number(r.totalRefundedSet.shopMoney.amount), currency: r.totalRefundedSet.shopMoney.currencyCode } : false;
}
