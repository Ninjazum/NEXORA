// REST routes for NEXORA Commerce: stores (Shopify), suppliers (CJ), orders, competitors, analytics, support.
import { bus, log } from "./bus.js";
import { aiEnabled } from "./config.js";
import { draftSupportReply, analyzeTrends } from "./ai.js";
import { notify } from "./discord-bot.js";
import { listProducts, patchProduct } from "./commerce/products.js";
import {
  listStores, connectStore, disconnectStore, syncStore, syncAllStores, getStoreProducts, allOrders,
  publishProduct, orderAddress, addTracking, setOrderSupplier, REQUIRED_SCOPES, SHOPIFY_API_VERSION,
} from "./commerce/shopify.js";
import { cjStatus, connectCj, disconnectCj, searchProducts, productVariants, freightOptions, createSupplierOrder, supplierOrderStatus } from "./commerce/suppliers.js";
import { listCompetitors, addCompetitor, removeCompetitor, checkCompetitor, checkDueCompetitors, competitorCatalog, competitorEvents, competitorSettings, setCompetitorSettings, trendSignals } from "./commerce/competitors.js";
import { requestAction } from "./core/policy.js";
import { profitReport, listAdSpend, addAdSpend, deleteAdSpend, insightSettings, setInsightSettings } from "./commerce/insights.js";

export function mountCommerceApi(api, broadcast) {
  const pushProducts = () => broadcast({ type: "products", products: listProducts() });
  let pending = null;
  bus.on("commerce.changed", (what) => {
    // coalesce bursts of changes into one push
    clearTimeout(pending);
    pending = setTimeout(() => broadcast({ type: "commerce.changed", what }), 300);
  });
  bus.on("commerce.event", (ev) => {
    broadcast({ type: "commerce.event", event: ev });
    notify(ev.title, ev.text);
  });

  // ── stores ──
  api.get("/commerce/stores", (_req, res) => res.json({ stores: listStores(), scopes: REQUIRED_SCOPES, apiVersion: SHOPIFY_API_VERSION }));
  api.post("/commerce/stores", async (req, res) => res.json(await connectStore(req.body)));
  api.delete("/commerce/stores/:id", (req, res) => {
    disconnectStore(req.params.id);
    log("info", "shopify", "Магазинът е изключен от NEXORA");
    res.json({ ok: true });
  });
  api.post("/commerce/stores/:id/sync", async (req, res) => res.json(await syncStore(req.params.id)));
  api.get("/commerce/stores/:id/products", (req, res) => res.json(getStoreProducts(req.params.id)));
  api.post("/commerce/products/:id/publish", async (req, res) => {
    const product = listProducts().find((p) => p.id === req.params.id);
    if (!product) throw new Error("Няма такъв продукт.");
    // through the Autopilot: logged, idempotent per click; always a DRAFT in Shopify
    const r = await requestAction("shopify.publish_draft", { productId: product.id, productName: product.name, storeId: String(req.body.storeId) }, { trigger: "user", requestedBy: "ти", idemKey: `pub:${product.id}:${Date.now()}` });
    pushProducts();
    res.json(r.result);
  });

  // ── suppliers ──
  api.get("/commerce/suppliers", (_req, res) => res.json({ cj: cjStatus() }));
  api.post("/commerce/suppliers/cj", async (req, res) => res.json(await connectCj(req.body.apiKey)));
  api.delete("/commerce/suppliers/cj", (_req, res) => {
    disconnectCj();
    res.json({ ok: true });
  });
  api.get("/commerce/suppliers/search", async (req, res) => res.json(await searchProducts(String(req.query.q || ""), Number(req.query.page) || 1)));
  api.get("/commerce/suppliers/variants/:pid", async (req, res) => res.json(await productVariants(req.params.pid)));
  api.get("/commerce/suppliers/freight/:vid", async (req, res) => res.json(await freightOptions(req.params.vid, String(req.query.country || "BG").toUpperCase())));
  api.post("/commerce/products/:id/supplier", (req, res) => {
    const s = req.body.supplier;
    const p = patchProduct(req.params.id, {
      supplier: s ? { source: "cj", pid: s.pid, vid: s.vid, sku: s.sku, name: String(s.name || "").slice(0, 200), image: s.image || null, cost: Number(s.cost), shipping: Number(s.shipping), logistic: s.logistic || null, maxDays: s.maxDays ?? null, country: s.country || "BG", linkedAt: Date.now() } : null,
    });
    log("ok", "commerce", s ? `${p.name} ← CJ ${s.sku || s.vid} · ${s.cost} + ${s.shipping} доставка → score ${p.score}` : `${p.name}: доставчикът е премахнат`);
    pushProducts();
    res.json(p);
  });

  // ── orders & fulfilment ──
  api.get("/commerce/orders", (_req, res) => res.json(allOrders().sort((a, b) => b.createdAt.localeCompare(a.createdAt))));

  /** Preview what would be sent to CJ for an order (no side effects, no customer data returned). */
  api.get("/commerce/orders/:storeId/:orderId/fulfil-preview", async (req, res) => {
    const order = allOrders().find((o) => o.storeId === req.params.storeId && o.id === decodeURIComponent(req.params.orderId));
    if (!order) throw new Error("Поръчката не е намерена.");
    const products = listProducts();
    const lines = order.items.filter((li) => (li.toSend ?? li.quantity) > 0).map((li) => {
      const p = products.find((x) => x.shopify && (x.shopify.variantId === li.variantId || x.shopify.productId === li.productId || (li.sku && x.shopify.sku === li.sku)));
      return { title: li.title, quantity: li.toSend ?? li.quantity, vid: p?.supplier?.vid ?? null, supplierName: p?.supplier?.name ?? null, cost: p?.supplier ? p.supplier.cost + p.supplier.shipping : null, logistic: p?.supplier?.logistic ?? null };
    });
    res.json({ order: { name: order.name, total: order.total, currency: order.currency }, lines, ready: lines.length > 0 && !order.moreItems && lines.every((l) => l.vid), estCost: +lines.reduce((s, l) => s + (l.cost ?? 0) * l.quantity, 0).toFixed(2) });
  });

  api.post("/commerce/orders/:storeId/:orderId/fulfil", async (req, res) => {
    const { storeId } = req.params;
    const orderId = decodeURIComponent(req.params.orderId);
    const order = allOrders().find((o) => o.storeId === storeId && o.id === orderId);
    if (!order) throw new Error("Поръчката не е намерена.");
    if (order.supplier?.orderId) throw new Error(`Вече има CJ поръчка ${order.supplier.orderId} за ${order.name}.`);
    if (req.body.confirm !== order.name) throw new Error("Потвърждението не съвпада с номера на поръчката.");
    // Same idempotency key as the Fulfillment Engine: a click and the autopilot can never both order.
    const r = await requestAction("cj.create_order", { storeId, orderId, orderName: order.name, logistic: req.body.logistic }, { trigger: "user", requestedBy: "ти", idemKey: `cj:${orderId}` });
    if (r.status === "duplicate") throw new Error("Тази поръчка вече е изпратена към CJ.");
    res.json(r.result);
  });

  api.post("/commerce/orders/:storeId/:orderId/supplier-status", async (req, res) => {
    const { storeId } = req.params;
    const orderId = decodeURIComponent(req.params.orderId);
    const order = allOrders().find((o) => o.storeId === storeId && o.id === orderId);
    if (!order?.supplier?.orderId) throw new Error("Няма CJ поръчка за тази поръчка.");
    const st = await supplierOrderStatus(order.supplier.orderId);
    res.json(setOrderSupplier(storeId, orderId, st));
  });

  api.post("/commerce/orders/:storeId/:orderId/tracking", async (req, res) => {
    const { storeId } = req.params;
    const orderId = decodeURIComponent(req.params.orderId);
    const order = allOrders().find((o) => o.storeId === storeId && o.id === orderId);
    const number = req.body.number || order?.supplier?.trackNumber;
    if (!number) throw new Error("Няма tracking номер.");
    const f = await addTracking(storeId, orderId, { number, company: req.body.company || order?.supplier?.logisticName || "Other", url: req.body.url || order?.supplier?.trackUrl, notify: req.body.notify !== false });
    setOrderSupplier(storeId, orderId, { trackingPushed: Date.now() });
    res.json(f);
  });

  // ── competitors & trends ──
  api.get("/commerce/competitors", (_req, res) => res.json({ stores: listCompetitors(), events: competitorEvents(150), settings: competitorSettings() }));
  api.post("/commerce/competitors", async (req, res) => res.json(await addCompetitor(req.body)));
  api.delete("/commerce/competitors/:id", (req, res) => {
    removeCompetitor(req.params.id);
    res.json({ ok: true });
  });
  api.post("/commerce/competitors/:id/check", async (req, res) => res.json(await checkCompetitor(req.params.id)));
  api.get("/commerce/competitors/:id/catalog", (req, res) => res.json(competitorCatalog(req.params.id)));
  api.put("/commerce/competitors/settings", (req, res) => res.json(setCompetitorSettings(req.body)));
  api.get("/commerce/trends", (req, res) => res.json(trendSignals({ days: Number(req.query.days) || 30 })));
  api.post("/commerce/trends/analyze", async (req, res) => {
    if (!aiEnabled()) throw new Error("AI ядрото е офлайн: добави ANTHROPIC_API_KEY в .env.");
    res.json(await analyzeTrends(trendSignals({ days: Number(req.body.days) || 30 })));
  });

  // ── analytics ──
  api.get("/commerce/analytics", (req, res) => res.json({ report: profitReport({ days: Number(req.query.days) || 30 }), adSpend: listAdSpend().slice(0, 200), settings: insightSettings() }));
  api.post("/commerce/adspend", (req, res) => {
    const e = addAdSpend(req.body);
    bus.emit("commerce.changed", "analytics");
    res.json(e);
  });
  api.delete("/commerce/adspend/:id", (req, res) => {
    deleteAdSpend(req.params.id);
    bus.emit("commerce.changed", "analytics");
    res.json({ ok: true });
  });
  api.put("/commerce/analytics/settings", (req, res) => res.json(setInsightSettings(req.body)));

  // ── support ──
  api.post("/commerce/support/draft", async (req, res) => {
    if (!aiEnabled()) throw new Error("AI ядрото е офлайн: добави ANTHROPIC_API_KEY в .env.");
    const message = String(req.body.message || "").slice(0, 4000);
    if (!message.trim()) throw new Error("Постави съобщението на клиента.");
    const num = String(req.body.orderName || message.match(/#?\b(\d{4,6})\b/)?.[1] || "").replace("#", "");
    const order = num ? allOrders().find((o) => o.name.replace("#", "") === num) : null;
    const facts = order
      ? { number: order.name, placed: order.createdAt.slice(0, 10), payment: order.financial, fulfillment: order.fulfillment, items: order.items.map((i) => `${i.quantity}× ${i.title}`), tracking: order.tracking.length ? order.tracking : order.supplier?.trackNumber ? [{ number: order.supplier.trackNumber, url: order.supplier.trackUrl }] : [], supplierStatus: order.supplier?.status ?? null }
      : null;
    const draft = await draftSupportReply({ message, storeName: order?.storeName || req.body.storeName, policy: req.body.policy, order: facts });
    res.json({ draft, order: facts });
  });

  // Background syncs run as persistent scheduled jobs (autopilot.js).
}
