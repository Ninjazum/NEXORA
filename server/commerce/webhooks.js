// Shopify webhooks: HMAC-SHA256 over the raw body (X-Shopify-Hmac-Sha256), shop domain check, and
// at-most-once processing per X-Shopify-Webhook-Id. Events only trigger work NEXORA already does on a schedule
// (store sync, fulfillment scan) — a forged or replayed webhook cannot create orders, refunds or prices.
import crypto from "node:crypto";
import { claimOnce, finishOnce, kvGet, kvSet } from "../core/db.js";
import { audit } from "../audit.js";
import { log } from "../bus.js";
import { secrets } from "./secrets.js";
import { storeById, markStore } from "./shopify-ops.js";

export function verifyShopifyHmac(rawBody, hmacHeader, secret) {
  if (!secret || !hmacHeader || !Buffer.isBuffer(rawBody)) return false;
  const digest = crypto.createHmac("sha256", secret).update(rawBody).digest();
  let given;
  try {
    given = Buffer.from(String(hmacHeader), "base64");
  } catch {
    return false;
  }
  return given.length === digest.length && crypto.timingSafeEqual(given, digest);
}

/** The signing secret: set explicitly in NEXORA, or the app's client secret (Dev Dashboard apps sign with it). */
export function webhookSecret(storeId) {
  const s = secrets.get().stores[storeId];
  return s?.webhookSecret || (s?.mode === "client" ? s.clientSecret : null) || null;
}
export function setWebhookSecret(storeId, secret) {
  const all = secrets.get();
  if (!all.stores[storeId]) throw new Error("Магазинът не е свързан.");
  all.stores[storeId].webhookSecret = String(secret || "").trim() || null;
  secrets.save();
}

const recent = () => kvGet("shopify.webhooks.recent", []);
function remember(ev) {
  kvSet("shopify.webhooks.recent", [ev, ...recent()].slice(0, 60));
}
export const recentWebhooks = () => recent();

/**
 * Returns { status, body } for the HTTP reply. onEvent(storeId, topic) schedules the follow-up work.
 */
export function handleShopifyWebhook(storeId, rawBody, headers, onEvent) {
  const store = storeById(storeId);
  if (!store) return { status: 404, body: "unknown store" };
  const secret = webhookSecret(storeId);
  if (!secret) return { status: 401, body: "webhook secret not configured" };
  if (!verifyShopifyHmac(rawBody, headers["x-shopify-hmac-sha256"], secret)) {
    audit("warn", "shopify", `Shopify webhook с невалиден подпис за ${store.name}`);
    return { status: 401, body: "invalid hmac" };
  }
  const shop = String(headers["x-shopify-shop-domain"] || "").toLowerCase();
  if (shop && shop !== store.domain) {
    audit("warn", "shopify", `Shopify webhook от чужд магазин ${shop.slice(0, 80)} към ${store.name}`);
    return { status: 401, body: "shop mismatch" };
  }
  const topic = String(headers["x-shopify-topic"] || "").slice(0, 60);
  const id = String(headers["x-shopify-webhook-id"] || headers["x-shopify-event-id"] || "").slice(0, 100);
  if (!id) return { status: 400, body: "missing webhook id" };
  const key = `shopify-wh:${storeId}:${id}`;
  if (!claimOnce(key).claimed) return { status: 200, body: "duplicate" }; // Shopify retries — process once
  remember({ at: Date.now(), storeId, store: store.name, topic, id });
  if (topic === "app/uninstalled") {
    markStore(storeId, { status: "error", error: "приложението е премахнато от магазина (app/uninstalled)" });
    audit("alert", "shopify", `Приложението е премахнато от ${store.name}`);
  }
  markStore(storeId, { lastWebhookAt: Date.now() });
  try {
    onEvent?.(storeId, topic);
  } catch (err) {
    log("warn", "shopify", `webhook ${topic}: ${err.message}`);
  }
  finishOnce(key, true, { topic });
  return { status: 200, body: "ok" };
}
