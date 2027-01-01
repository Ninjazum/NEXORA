// REST routes for Phase 3: Product Pipeline & Hunter, pricing rules, supplier reconciliation, Shopify webhooks,
// support inbox and returns. Store-changing operations always go through Autopilot actions.
import express from "express";
import { productEvidence } from "./commerce/intel.js";
import { listLaunches, getLaunch, createLaunch, cancelLaunch, nudge, launchSettings, setLaunchSettings, STAGES as LAUNCH_STAGES, STAGE_LABEL } from "./commerce/launch.js";
import { enqueue as enqueueJob } from "./core/queue.js";
import { bus, log } from "./bus.js";
import { aiEnabled } from "./config.js";
import { draftSupportReply } from "./ai.js";
import { enqueue, getJob } from "./core/queue.js";
import { requestAction, getPolicy, budgetLeft } from "./core/policy.js";
import { listProducts, patchProductMeta, STAGES } from "./commerce/products.js";
import { listStores, allOrders, OPTIONAL_SCOPES } from "./commerce/shopify.js";
import { registerWebhooks, WEBHOOK_TOPICS, storeById } from "./commerce/shopify-ops.js";
import { getPipelineSettings, setPipelineSettings, lastHunt, lastLifecycle, lastInventory, validateSupplier } from "./commerce/pipeline.js";
import { getPricingRules, setPricingRules, pricingPlan, profitAt } from "./commerce/pricing.js";
import { lastSupplierReconcile, reconcileSupplierOrders } from "./commerce/fulfillment.js";
import { handleShopifyWebhook, setWebhookSecret, webhookSecret, recentWebhooks } from "./commerce/webhooks.js";
import { listTickets, getTicket, createTicket, updateTicket, orderFacts, supportStats, intakeToken, rotateIntakeToken, checkIntakeToken, CATEGORIES } from "./commerce/support.js";
import { listReturns, getReturn, createReturn, setReturnStatus, REASONS } from "./commerce/returns.js";
import { onShopifyWebhook, requestRefund } from "./autopilot-commerce.js";
import { audit } from "./audit.js";
import { aiAvailable, whyNoAi } from "./ai-gateway.js";

export function mountCommerceAutoApi(app, api, broadcast) {
  let t;
  const changed = (what) => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what }), 300);
  };
  bus.on("support.changed", () => changed("support"));
  bus.on("products.changed", () => broadcast({ type: "products", products: listProducts() }));

  // ── public webhooks (self-authenticating; reachable through the tunnel) ──
  app.post("/api/webhook/shopify/:storeId", express.raw({ type: "*/*", limit: "2mb" }), (req, res) => {
    const r = handleShopifyWebhook(String(req.params.storeId), req.body, req.headers, onShopifyWebhook);
    res.status(r.status).send(r.body);
  });
  const hits = [];
  app.post("/api/webhook/support/:token", express.json({ limit: "64kb" }), (req, res) => {
    const now = Date.now();
    while (hits.length && hits[0] < now - 60_000) hits.shift();
    if (hits.length >= 30) return res.status(429).json({ error: "rate limit" });
    hits.push(now);
    if (!checkIntakeToken(req.params.token)) {
      audit("warn", "support", `Support intake с грешен токен от ${req.ip}`);
      return res.status(401).json({ error: "bad token" });
    }
    try {
      const b = req.body || {};
      const tk = createTicket({ channel: String(b.channel || "webhook").slice(0, 30), name: b.name || "", email: b.email || "", subject: b.subject || "", message: b.message || b.body || "", orderName: b.orderNumber || b.order || "", extId: b.id || null });
      if (!tk.duplicate) bus.emit("support.ticket.new", tk.id);
      res.json({ ok: true, id: tk.id, duplicate: Boolean(tk.duplicate) });
    } catch (err) {
      res.status(400).json({ error: err.message });
    }
  });

  // ── pipeline & hunter ──
  api.get("/commerce/pipeline", (_req, res) =>
    res.json({ products: listProducts().map((p) => ({ ...p, netMarginPct: profitAt(p, p.sellPrice).marginPct, evidence: productEvidence(p) })), stages: STAGES, settings: getPipelineSettings(), hunter: lastHunt(), lifecycle: lastLifecycle(), inventory: lastInventory(), stores: listStores().map((s) => ({ id: s.id, name: s.name })) }),
  );
  api.put("/commerce/pipeline/settings", (req, res) => res.json(setPipelineSettings(req.body || {})));
  const job = (type, source) => enqueue(type, {}, { source, maxAttempts: 1 });
  api.post("/commerce/pipeline/hunt", (_req, res) => res.json({ jobId: job("commerce.hunt", "ръчно") }));
  api.post("/commerce/pipeline/run", (_req, res) => res.json({ jobId: job("commerce.pipeline", "ръчно") }));
  api.post("/commerce/pipeline/inventory", (_req, res) => res.json({ jobId: job("commerce.inventory", "ръчно") }));
  api.get("/commerce/jobs/:id", (req, res) => res.json(getJob(req.params.id)));
  // ── Product Launch Engine ──
  let lt;
  bus.on("launch.changed", () => {
    clearTimeout(lt);
    lt = setTimeout(() => broadcast({ type: "commerce.changed", what: "launch" }), 300);
  });
  const candidates = () => {
    const busy = new Set(listLaunches(200).filter((l) => ["running", "waiting_user", "waiting_approval", "blocked"].includes(l.status)).map((l) => l.product_id));
    return listProducts().filter((p) => ["research", "candidate", "listed"].includes(p.status || "research") && !busy.has(p.id)).map((p) => ({ id: p.id, name: p.name, score: p.score, verdict: p.verdict, status: p.status || "research", supplier: Boolean(p.supplier?.vid), confidence: productEvidence(p).confidence }));
  };
  api.get("/launch", (_req, res) => res.json({ launches: listLaunches(50), settings: launchSettings(), stages: LAUNCH_STAGES, labels: STAGE_LABEL, candidates: candidates() }));
  api.put("/launch/settings", (req, res) => res.json(setLaunchSettings(req.body || {})));
  api.post("/launch", (req, res) => {
    const l = createLaunch({ productId: req.body?.productId || null, by: "ти" });
    enqueueJob("launch.advance", { id: l.id, trigger: "user" }, { source: "ръчно", maxAttempts: 1 });
    res.json(l);
  });
  api.post("/launch/:id/cancel", async (req, res) => res.json(await cancelLaunch(req.params.id, "ти")));
  api.post("/launch/:id/advance", (req, res) => {
    if (!getLaunch(req.params.id)) throw new Error("Няма такова пускане.");
    nudge(req.params.id);
    res.json({ jobId: enqueueJob("launch.advance", { id: req.params.id, trigger: "user" }, { source: "ръчно", maxAttempts: 1 }) });
  });

  api.post("/commerce/products/:id/validate-supplier", async (req, res) => res.json(await validateSupplier(req.params.id)));
  api.post("/commerce/products/:id/stage", (req, res) => {
    const status = String(req.body.status || "");
    if (!STAGES.includes(status)) throw new Error("Непознат етап.");
    res.json(patchProductMeta(req.params.id, { status, ...(status === "testing" ? { testingSince: Date.now() } : {}), ...(status !== "testing" ? { suggestion: null } : {}) }, `етап → ${status} (ти)`));
    bus.emit("products.changed");
  });

  // ── pricing ──
  api.get("/commerce/pricing", (_req, res) => res.json({ rules: getPricingRules(), limits: getPolicy().limits.pricing, plan: pricingPlan() }));
  api.put("/commerce/pricing/rules", (req, res) => res.json(setPricingRules(req.body || {})));
  api.post("/commerce/pricing/run", (_req, res) => res.json({ jobId: job("commerce.reprice", "ръчно") }));
  api.post("/commerce/pricing/apply", async (req, res) => {
    const row = pricingPlan().find((r) => r.productId === req.body.productId);
    if (!row?.suggested) throw new Error("Няма предложена цена за този продукт.");
    const to = req.body.price ? Number(req.body.price) : row.suggested;
    // your click = your approval; budgets/limits checks in prepare still block invalid prices
    const r = await requestAction("shopify.update_price", { productId: row.productId, productName: row.name, from: row.current, to }, { trigger: "user", requestedBy: "ти", idemKey: `price:${row.variantId}:${to}:${Date.now()}` });
    res.json(r);
  });

  // ── fulfillment: reconciliation & webhooks ──
  api.get("/commerce/fulfillment", (_req, res) =>
    res.json({
      reconcile: lastSupplierReconcile(),
      topics: WEBHOOK_TOPICS,
      optionalScopes: OPTIONAL_SCOPES,
      stores: listStores().map((s) => ({ id: s.id, name: s.name, domain: s.domain, auth: s.auth, webhooks: s.webhooks || null, lastWebhookAt: s.lastWebhookAt || null, hasSecret: Boolean(webhookSecret(s.id)), path: `/api/webhook/shopify/${s.id}` })),
      recent: recentWebhooks(),
      awaitingTracking: allOrders().filter((o) => o.supplier?.trackNumber && !o.supplier.trackingPushed && !o.cancelled).map((o) => ({ storeId: o.storeId, orderId: o.id, name: o.name, number: o.supplier.trackNumber })),
    }),
  );
  api.post("/commerce/fulfillment/reconcile", async (_req, res) => res.json(await reconcileSupplierOrders()));
  api.put("/commerce/stores/:id/webhook-secret", (req, res) => {
    setWebhookSecret(req.params.id, req.body.secret);
    audit("info", "credentials", `Webhook подпис за магазин ${storeById(req.params.id)?.name ?? req.params.id} е ${req.body.secret ? "записан" : "изтрит"}`);
    res.json({ ok: true });
  });
  api.post("/commerce/stores/:id/webhooks", async (req, res) => res.json(await registerWebhooks(req.params.id, req.body.publicBase)));

  // ── support ──
  api.get("/support", (_req, res) =>
    res.json({
      tickets: listTickets(),
      stats: supportStats(),
      categories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])),
      returns: listReturns(),
      reasons: REASONS,
      policy: getPolicy().limits.support,
      intakePath: `/api/webhook/support/${intakeToken()}`,
      aiEnabled: aiEnabled(),
      orders: allOrders().filter((o) => !o.cancelled).slice(0, 300).map((o) => ({ storeId: o.storeId, id: o.id, name: o.name, createdAt: o.createdAt, financial: o.financial, total: o.total, refunded: o.refunded, currency: o.currency, items: o.items.map((i) => ({ id: i.id, title: i.title, quantity: i.quantity, price: i.price })) })),
    }),
  );
  api.post("/support/tickets", (req, res) => {
    const tk = createTicket({ ...req.body, channel: "manual" });
    bus.emit("support.ticket.new", tk.id);
    res.json(tk);
  });
  api.post("/support/tickets/:id", (req, res) => res.json(updateTicket(req.params.id, req.body || {})));
  api.post("/support/tickets/:id/ai-draft", async (req, res) => {
    if (!aiEnabled()) throw new Error("AI ядрото е офлайн: добави ANTHROPIC_API_KEY в .env.");
    if (!aiAvailable()) throw new Error(`AI не е наличен: ${whyNoAi()}.`);
    const tk = getTicket(req.params.id);
    if (!tk) throw new Error("Няма такова запитване.");
    const d = await draftSupportReply({ message: `${tk.subject ? `${tk.subject}\n` : ""}${tk.message}`, storeName: storeById(tk.store_id)?.name, order: orderFacts(tk), policy: req.body?.policy });
    res.json(updateTicket(tk.id, { draft: d.reply + (d.internalNote ? `\n\n— бележка за теб: ${d.internalNote}` : ""), draft_by: "AI", status: tk.status === "open" ? "drafted" : tk.status }));
  });
  api.post("/support/intake/rotate", (_req, res) => {
    rotateIntakeToken();
    audit("info", "credentials", "Support intake токенът е сменен");
    res.json({ intakePath: `/api/webhook/support/${intakeToken()}` });
  });

  // ── returns ──
  api.post("/returns", (req, res) => res.json(createReturn(req.body || {})));
  api.post("/returns/:id/status", async (req, res) => {
    const r = setReturnStatus(req.params.id, String(req.body.status), { note: String(req.body.note || "").slice(0, 300) });
    let refund = null;
    // received back + small enough for the automatic limit → the policy may refund on its own
    if (r.status === "received" && getPolicy().limits.support.autoRefundMax > 0) refund = await requestRefund(r.id, r.refund_amount, { trigger: "auto", by: "Returns" }).catch((e) => ({ status: "error", reason: e.message }));
    res.json({ ...r, refundRequest: refund });
  });
  api.post("/returns/:id/refund", async (req, res) => {
    const ret = getReturn(req.params.id);
    if (!ret) throw new Error("Няма такова връщане.");
    const amount = Number(req.body.amount ?? ret.refund_amount);
    if (req.body.confirm !== ret.order_name) throw new Error("Потвърждението не съвпада с номера на поръчката.");
    const r = await requestRefund(ret.id, amount, { trigger: "user", by: "ти" });
    if (r.status === "duplicate") throw new Error("Това връщане вече е възстановено.");
    log("ok", "support", `Възстановяване по ${ret.order_name}: ${amount}`);
    res.json(r);
  });
}
