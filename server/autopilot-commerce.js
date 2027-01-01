// Phase 3 — Autonomous Dropshipping: Autopilot actions, jobs and schedules.
// Store-changing operations are actions (mode, approvals, budgets, idempotency, audit); the rest are analysis jobs.
import { bus, log } from "./bus.js";
import { execLog } from "./core/db.js";
import { registerJob, ensureSchedule, enqueue } from "./core/queue.js";
import { registerAction, requestAction, effectiveMode, getPolicy, budgetLeft } from "./core/policy.js";
import { aiEnabled } from "./config.js";
import { toBase, fxGuard } from "./core/money.js";
import { writeProductCopy, draftSupportReply, estimateProduct, generateAdCreatives } from "./ai.js";
import { advanceLaunches, listLaunches, nudge } from "./commerce/launch.js";
import { listProducts } from "./commerce/products.js";
import { allOrders, addTracking, setOrderSupplier, syncStore, getStoreProducts } from "./commerce/shopify.js";
import { updateVariantPrice, setProductStatus, createRefund, storeById, findRefundByNote, updateDescription } from "./commerce/shopify-ops.js";
import { getAsset as getCreativeAsset } from "./creative/studio.js";
import { pricingPlan, profitAt } from "./commerce/pricing.js";
import { runHunter, runLifecycle, inventorySync } from "./commerce/pipeline.js";
import { reconcileSupplierOrders } from "./commerce/fulfillment.js";
import { triage } from "./commerce/support.js";
import { getReturn, createReturn, refundCheck, recordRefund, setReturnStatus } from "./commerce/returns.js";
import { aiAvailable, whyNoAi } from "./ai-gateway.js";

const findOrder = (storeId, orderId) => {
  const o = allOrders().find((x) => x.storeId === storeId && x.id === orderId);
  if (!o) throw new Error("Поръчката не е намерена — синхронизирай магазина.");
  return o;
};

// ── actions ──────────────────────────────────────────────────

registerAction("shopify.update_price", {
  engine: "commerce",
  external: true,
  retrySafe: true, // sets an absolute price — repeating it changes nothing
  title: (p) => `Цена: ${p.productName} ${p.from} → ${p.to}`,
  prepare: async ({ productId, to }) => {
    const product = listProducts().find((x) => x.id === productId);
    if (!product?.shopify?.variantId) return { block: "продуктът не е свързан с Shopify" };
    const sp = getStoreProducts(product.shopify.storeId).find((x) => x.id === product.shopify.productId);
    const current = sp?.variants.find((v) => v.id === product.shopify.variantId)?.price ?? product.sellPrice;
    if (!(to > 0)) return { block: "невалидна цена" };
    const L = getPolicy().limits.pricing;
    const changePct = ((to - current) / current) * 100;
    const margin = profitAt(product, to).marginPct;
    const reasons = [];
    if (Math.abs(changePct) > L.maxChangePct) reasons.push(`промяна ${changePct.toFixed(1)}% > лимит ${L.maxChangePct}%`);
    if (margin < L.minMarginPct) reasons.push(`марж ${margin}% < минимум ${L.minMarginPct}%`);
    const fx = fxGuard();
    if (fx) reasons.push(`${fx} — маржът е изчислен с тях`);
    return { details: { product: product.name, from: current, to, changePct: +changePct.toFixed(1), marginPct: margin }, needsApproval: reasons.join("; ") || null };
  },
  run: async ({ productId, to }) => {
    const product = listProducts().find((x) => x.id === productId);
    return updateVariantPrice(product.shopify.storeId, product.shopify.productId, product.shopify.variantId, to);
  },
});

registerAction("shopify.set_status", {
  engine: "commerce",
  external: true,
  retrySafe: true,
  title: (p) => `Свали от продажба: ${p.productName}`,
  prepare: async ({ storeId, productId, reason }) => {
    if (!storeById(storeId)) return { block: "няма такъв магазин" };
    const sp = getStoreProducts(storeId).find((x) => x.id === productId);
    if (sp && sp.status !== "ACTIVE") return { block: `продуктът вече е ${sp.status}` };
    return { details: { reason } }; // protective: in AUTONOMOUS it runs without asking
  },
  run: async ({ storeId, productId, status = "DRAFT", productName }) => {
    const r = await setProductStatus(storeId, productId, status);
    bus.emit("commerce.event", { kind: "product", title: `⏸ ${productName} е свален от продажба`, text: "Доставчикът няма наличност. Върни го на ACTIVE в Shopify, когато се появи." });
    return r;
  },
});

registerAction("shopify.update_description", {
  engine: "commerce",
  external: true,
  retrySafe: true, // sets the whole description — repeating gives the same result
  title: (p) => `Нова продуктова страница: ${p.productName}`,
  prepare: async ({ storeId, productId, assetId }) => {
    if (!storeById(storeId)) return { block: "няма такъв магазин" };
    const a = getCreativeAsset(assetId);
    if (a?.kind !== "landing") return { block: "няма такава страница" };
    return { details: { headline: a.content.data.headline, length: a.content.html.length, note: "сменя само описанието; статусът на продукта не се променя" } };
  },
  run: async ({ storeId, productId, assetId }) => updateDescription(storeId, productId, getCreativeAsset(assetId).content.html),
});

registerAction("shopify.add_tracking", {
  engine: "fulfillment",
  external: true,
  reconcile: async ({ storeId, orderId, number }) => {
    await syncStore(storeId).catch(() => {});
    const o = allOrders().find((x) => x.storeId === storeId && x.id === orderId);
    if (!o) return null;
    if (o.tracking.some((t) => t.number === number)) {
      setOrderSupplier(storeId, orderId, { trackingPushed: Date.now() });
      return { done: true, result: { number } };
    }
    return { done: false }; // Shopify refuses a second fulfilment anyway
  },
  title: (p) => `Tracking ${p.number} → ${p.orderName} (имейл до клиента)`,
  prepare: async ({ storeId, orderId, number }) => {
    const o = findOrder(storeId, orderId);
    if (o.cancelled) return { block: "поръчката е отказана" };
    if (o.supplier?.trackingPushed) return { block: "tracking вече е изпратен" };
    if (o.tracking.some((t) => t.number === number)) return { block: "този номер вече е в Shopify" };
    return { details: { order: o.name, number, note: "Shopify изпраща имейл на клиента" } };
  },
  run: async ({ storeId, orderId, number, company, url }) => {
    const f = await addTracking(storeId, orderId, { number, company, url, notify: true });
    setOrderSupplier(storeId, orderId, { trackingPushed: Date.now() });
    return f;
  },
});

registerAction("shopify.refund", {
  engine: "support",
  external: true,
  // after a crash: ask Shopify whether the refund with this return's note exists — never refund twice
  reconcile: async ({ returnId }) => {
    const ret = getReturn(returnId);
    if (!ret) return null;
    if (ret.status === "refunded") return { done: true, result: ret.refund };
    const found = await findRefundByNote(ret.store_id, ret.order_id, `NEXORA return ${ret.id}`);
    if (found) {
      recordRefund(returnId, found);
      return { done: true, result: found };
    }
    return found === false ? { done: false } : null;
  },
  title: (p) => `Възстановяване ${p.amount} по ${p.orderName}`,
  prepare: async ({ returnId, amount }) => {
    const c = refundCheck(getReturn(returnId), Number(amount));
    if (c.block) return { block: c.block };
    return { amount: c.amountEur, budget: "refunds", currency: "EUR", details: c.details, needsApproval: c.needsApproval }; // budget in EUR
  },
  run: async ({ returnId, amount, notify = true }) => {
    const ret = getReturn(returnId);
    if (ret.status === "refunded") throw Object.assign(new Error("вече е възстановено"), { permanent: true });
    setReturnStatus(returnId, "refund_pending", { by: "Autopilot" });
    try {
      const r = await createRefund(ret.store_id, ret.order_id, ret.items.map((i) => ({ lineItemId: i.lineItemId, quantity: i.quantity })), { maxAmount: Number(amount), note: `NEXORA return ${ret.id}`, notify });
      recordRefund(returnId, r);
      let eur = r.amount;
      try {
        eur = +toBase(r.amount, r.currency).toFixed(2);
      } catch {}
      return { ...r, actualAmount: eur };
    } catch (err) {
      setReturnStatus(returnId, ret.status, { by: "Autopilot", note: `неуспешно: ${err.message}` });
      throw err;
    }
  },
});

/** Ask for a refund of a return case. The policy decides: automatic, approval, or blocked. */
export function requestRefund(returnId, amount, { trigger = "auto", by = "Returns" } = {}) {
  const ret = getReturn(returnId);
  if (!ret) throw new Error("Няма такова връщане.");
  return requestAction("shopify.refund", { returnId, amount: Number(amount), orderName: ret.order_name }, { trigger, requestedBy: by, idemKey: `refund:${returnId}` });
}

// ── jobs ─────────────────────────────────────────────────────

const skipIfManual = (engine) => (effectiveMode(engine) === "manual" ? { skipped: `${engine} е в ръчен режим` } : null);

// Product Launch Engine: advances every active launch (also right after an approval decision)
const launchDeps = {
  ai: {
    available: () => aiAvailable(),
    estimate: (p) => estimateProduct(p),
    copy: (p) => writeProductCopy(p),
    creatives: (p) => generateAdCreatives(p, { platform: "meta", count: 3 }),
  },
};
registerJob("launch.advance", async (payload = {}) => {
  if (payload.trigger !== "user") {
    const skip = skipIfManual("commerce");
    if (skip) return skip;
  }
  return advanceLaunches({ deps: launchDeps, only: payload.id || null, force: Boolean(payload.id) });
}, { engine: "commerce" });
let launchKick;
bus.on("approvals.changed", () => {
  clearTimeout(launchKick);
  launchKick = setTimeout(() => {
    for (const l of listLaunches(100).filter((x) => x.status === "waiting_approval")) nudge(l.id);
    // The timer already coalesces bursts. Two separate approvals can arrive
    // in the same five seconds, even across a restart. Each needs a fresh scan.
    // Individual launch actions retain their own persistent idempotency keys.
    enqueue("launch.advance", {}, { source: "одобрение" });
  }, 1500);
});

registerJob("commerce.hunt", async (_p, job) => skipIfManual("intelligence") || runHunter({ by: job.source || "график" }), { engine: "intelligence" });
registerJob("commerce.pipeline", async () => skipIfManual("commerce") || runLifecycle({ writeCopy: (p) => writeProductCopy(p) }), { engine: "commerce" });
registerJob("commerce.inventory", async () => skipIfManual("commerce") || inventorySync(), { engine: "commerce" });
registerJob("commerce.reprice", async () => {
  const skip = skipIfManual("commerce");
  if (skip) return skip;
  const out = [];
  for (const row of pricingPlan().filter((r) => r.action && r.shopifyStatus !== "ARCHIVED")) {
    const r = await requestAction("shopify.update_price", { productId: row.productId, productName: row.name, from: row.current, to: row.suggested }, { trigger: "auto", requestedBy: "Pricing Rules", idemKey: `price:${row.variantId}:${row.suggested}` }).catch((e) => ({ status: "error", reason: e.message }));
    out.push({ product: row.name, from: row.current, to: row.suggested, status: r.status });
  }
  return { changes: out };
}, { engine: "commerce" });
registerJob("fulfillment.reconcile", async () => skipIfManual("fulfillment") || reconcileSupplierOrders(), { engine: "fulfillment" });
registerJob("support.triage", async () => {
  const skip = skipIfManual("support");
  if (skip) return skip;
  const REASON = { damaged: "damaged", refund: "other", return: "changed_mind" };
  return triage({
    aiAllowed: aiAvailable(),
    draftAi: (t, facts) => draftSupportReply({ message: `${t.subject ? `${t.subject}\n` : ""}${t.message}`, storeName: storeById(t.store_id)?.name, order: facts }),
    openReturn: (t) => {
      try {
        return createReturn({ storeId: t.store_id, orderId: t.order_id, reason: REASON[t.category] || "other", note: `от запитване: ${t.subject || t.message.slice(0, 80)}`, ticketId: t.id });
      } catch (err) {
        execLog("support", "return", "skipped", `${t.order_name}: ${err.message}`, t.id);
        return null;
      }
    },
  });
}, { engine: "support" });

/** Webhook-triggered: refresh one store now, then let the fulfillment scan pick up new paid orders. */
registerJob("shopify.sync.store", async ({ storeId, topic }) => {
  const r = await syncStore(storeId);
  // several topics can share one window, so always let the (cheap) fulfillment scan look at the fresh orders
  const end = windowEnd(30000);
  enqueue("fulfillment.scan", {}, { runAt: end, idemKey: `wh-scan:${end}`, source: `webhook ${topic}` });
  return r;
}, { engine: "commerce" });

/** Coalescing window: the job runs when the window closes, so every event inside it is covered by one run. */
const windowEnd = (ms) => Math.ceil((Date.now() + 1) / ms) * ms;

export function onShopifyWebhook(storeId, topic) {
  // bursts (orders/create + orders/paid + orders/updated) → one sync at the end of a 10 s window
  const end = windowEnd(10000);
  enqueue("shopify.sync.store", { storeId, topic }, { runAt: end, idemKey: `wh-sync:${storeId}:${end}`, source: `webhook ${topic}` });
}

bus.on("support.ticket.new", (ticketId) => enqueue("support.triage", {}, { idemKey: `triage:${ticketId}`, source: "ново запитване" }));

export function initCommerceAutopilot() {
  ensureSchedule({ id: "sys:hunter", label: "Product Hunter", engine: "intelligence", jobType: "commerce.hunt", kind: "daily", time: "07:30", enabled: true, system: true });
  ensureSchedule({ id: "sys:pipeline", label: "Product Pipeline (етапи)", engine: "commerce", jobType: "commerce.pipeline", kind: "interval", everyMin: 60, enabled: true, system: true });
  ensureSchedule({ id: "sys:inventory", label: "Наличности при доставчика", engine: "commerce", jobType: "commerce.inventory", kind: "interval", everyMin: 360, enabled: true, system: true });
  ensureSchedule({ id: "sys:reprice", label: "Ценови правила", engine: "commerce", jobType: "commerce.reprice", kind: "daily", time: "06:00", enabled: true, system: true });
  ensureSchedule({ id: "sys:supplier-reconcile", label: "Сверка с доставчика + tracking", engine: "fulfillment", jobType: "fulfillment.reconcile", kind: "interval", everyMin: 30, enabled: true, system: true });
  ensureSchedule({ id: "sys:launch", label: "Product Launch Engine", engine: "commerce", jobType: "launch.advance", kind: "interval", everyMin: 10, enabled: true, system: true });
  ensureSchedule({ id: "sys:support", label: "Support triage", engine: "support", jobType: "support.triage", kind: "interval", everyMin: 10, enabled: true, system: true });
  log("ok", "commerce", "Commerce Autopilot (Phase 3) е зареден");
}
