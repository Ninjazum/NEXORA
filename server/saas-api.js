// REST routes for the SaaS Manager (owner) and the Stripe webhook (public, signature-verified).
import express from "express";
import { bus, log } from "./bus.js";
import { db } from "./core/db.js";
import { listProducts, getProduct, createProduct, updateProduct, createPlan, setPlanActive, listSubscriptions, getSubscription, createSubscription, updateSubscription, recordPayment, listPayments, productMetrics, mrrHistory, saasActions, advanceSubscriptions, clientHealth, onboarding, listTickets, createTicket, updateTicket, seedLeadPilotProduct, SUB_STATUS } from "./saas/manager.js";
import { stripeWebhook, stripeConfigured } from "./saas/stripe.js";
import { listTenants } from "./leadpilot/tenants.js";
import { registerJob, ensureSchedule } from "./core/queue.js";

registerJob("saas.calendar", () => advanceSubscriptions(), { engine: "core" });

export function mountSaasApi(app, api, broadcast) {
  seedLeadPilotProduct();
  ensureSchedule({ id: "sys:saas-calendar", label: "SaaS: пробни периоди, просрочия и дневен MRR", engine: "core", jobType: "saas.calendar", kind: "interval", everyMin: 60, enabled: true, system: true });
  let t;
  bus.on("saas.changed", () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "saas" }), 300);
  });
  // Stripe → NEXORA (raw body for the signature; public, self-authenticating)
  app.post("/api/webhook/stripe", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => {
    try {
      res.json({ ok: true, result: stripeWebhook(req.body.toString("utf8"), req.headers["stripe-signature"]) });
    } catch (err) {
      log("warn", "saas", `Stripe webhook: ${err.message}`);
      res.status(err.status || 400).json({ error: err.message });
    }
  });

  api.get("/saas", (_req, res) =>
    res.json({
      products: listProducts().map((p) => ({ ...p, metrics: productMetrics(p.id), mrrHistory: mrrHistory(p.id), subscriptions: listSubscriptions(p.id), tickets: listTickets(p.id), payments: listPayments(null, 300).filter((x) => listSubscriptions(p.id).some((s) => s.id === x.subscription_id)).slice(0, 50) })),
      health: listTenants().map((x) => clientHealth(x.id)).sort((a, b) => a.score - b.score),
      tenants: listTenants().map((x) => ({ id: x.id, name: x.name })),
      actions: saasActions(),
      statuses: SUB_STATUS,
      stripe: stripeConfigured(),
    }),
  );
  api.post("/saas/products", (req, res) => res.json(createProduct({ name: req.body?.name, description: req.body?.description, businessId: req.body?.businessId || null }, "ти")));
  api.patch("/saas/products/:id", (req, res) => res.json(updateProduct(req.params.id, req.body || {})));
  api.post("/saas/products/:id/plans", (req, res) => res.json(createPlan(req.params.id, { name: req.body?.name, priceEur: Number(req.body?.priceEur), interval: req.body?.interval || "month", limits: req.body?.limits || {} })));
  api.patch("/saas/plans/:id", (req, res) => {
    setPlanActive(req.params.id, Boolean(req.body?.active));
    res.json({ ok: true });
  });
  api.post("/saas/subscriptions", (req, res) => res.json(createSubscription({ productId: req.body?.productId, planId: req.body?.planId, tenantId: req.body?.tenantId || null, customer: req.body?.customer || "", email: req.body?.email || "", trialDays: Number(req.body?.trialDays) || 0 }, "ти")));
  api.patch("/saas/subscriptions/:id", (req, res) => {
    const b = req.body || {};
    if (b.stripeSubscriptionId !== undefined) {
      const ref = String(b.stripeSubscriptionId || "").trim();
      if (ref && !/^sub_[A-Za-z0-9]{6,}$/.test(ref)) return res.status(400).json({ error: "Stripe абонаментът започва със sub_…" });
      db.prepare("UPDATE saas_subscriptions SET provider = ?, provider_ref = ?, updated_at = ? WHERE id = ?").run(ref ? "stripe" : "manual", ref || null, Date.now(), req.params.id);
      bus.emit("saas.changed");
    }
    res.json(b.status || b.planId ? updateSubscription(req.params.id, { status: b.status, planId: b.planId, cancelReason: b.cancelReason }, "ти") : getSubscription(req.params.id));
  });
  // a payment YOU saw arrive (bank transfer, cash, …)
  api.post("/saas/subscriptions/:id/payments", (req, res) => res.json(recordPayment(req.params.id, { amountEur: Number(req.body?.amountEur), status: req.body?.status || "paid", source: "manual", note: req.body?.note || "" }, "ти")));
  api.post("/saas/tickets", (req, res) => res.json(createTicket(req.body || {})));
  api.patch("/saas/tickets/:id", (req, res) => {
    updateTicket(req.params.id, req.body || {});
    res.json({ ok: true });
  });
  // ── Stripe (both directions, only with STRIPE_SECRET_KEY) ──
  api.get("/saas/stripe", async (_req, res) => res.json((await import("./saas/stripe-api.js")).stripeStatus()));
  api.post("/saas/plans/:id/stripe", async (req, res) => res.json(await (await import("./saas/stripe-api.js")).syncPlanToStripe(req.params.id, "ти")));
  api.post("/saas/checkout", async (req, res) => res.json(await (await import("./saas/stripe-api.js")).createCheckout({ planId: req.body?.planId, email: req.body?.email, tenantName: req.body?.tenantName || "", tenantId: req.body?.tenantId || null, trialDays: Number(req.body?.trialDays) || 0 }, "ти")));
  api.post("/saas/subscriptions/:id/portal", async (req, res) => res.json(await (await import("./saas/stripe-api.js")).billingPortal(req.params.id, "/#/saas")));
  api.post("/saas/stripe/reconcile", async (req, res) => res.json(await (await import("./saas/stripe-api.js")).reconcile({ apply: req.body?.apply === true, by: "ти" })));
  api.get("/saas/health/:tenantId", (req, res) => res.json({ health: clientHealth(req.params.tenantId), onboarding: onboarding(req.params.tenantId) }));
}
