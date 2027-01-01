// Stripe → both directions, only when YOU configure it (STRIPE_SECRET_KEY; use a sk_test_… key from the Stripe
// sandbox first). NEXORA never sees a card: Stripe Checkout and the Billing Portal are Stripe's own pages.
//   • plans → Stripe prices (on your click)        • Checkout link for a new or existing client (trial optional)
//   • provisioning ONLY from the signature-verified webhook (checkout.session.completed), never from the redirect
//   • plan changes, trial → active, failed payments and cancellations follow Stripe's events
//   • Billing Portal for the client (their invoices, card, cancel)  • reconciliation: NEXORA vs Stripe, a report
// Money is never marked as paid from a browser redirect.
import { db, uid } from "../core/db.js";
import { bus, log } from "../bus.js";
import { audit } from "../audit.js";
import { config } from "../config.js";
import { listProducts, listPlans, createSubscription, updateSubscription, getSubscription, tenantSubscription } from "./manager.js";
import { createTenant, getTenant } from "../leadpilot/tenants.js";

const KEY = () => String(process.env.STRIPE_SECRET_KEY || "").trim();
const API = () => process.env.NEXORA_STRIPE_API_URL || "https://api.stripe.com";
export const stripeApiConfigured = () => /^(sk|rk)_(test|live)_/.test(KEY());
export const stripeTestMode = () => /^(sk|rk)_test_/.test(KEY());
const base = () => (config.remote.enabled && config.remote.publicUrl ? config.remote.publicUrl : `http://localhost:${config.listenPort || config.port}`);

/** Stripe's form encoding: nested keys as a[b][0][c]=v. */
export function form(obj, prefix = "", out = new URLSearchParams()) {
  for (const [k, v] of Object.entries(obj)) {
    if (v == null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v, key, out);
    else out.append(key, String(v));
  }
  return out;
}
async function stripe(method, path, body = null, { idem = null } = {}) {
  if (!stripeApiConfigured()) throw Object.assign(new Error("Stripe не е настроен: добави STRIPE_SECRET_KEY (sk_test_… от тестовия режим) в .env."), { status: 409 });
  const res = await fetch(`${API()}${path}`, {
    method,
    headers: { authorization: `Bearer ${KEY()}`, ...(body ? { "content-type": "application/x-www-form-urlencoded" } : {}), ...(idem ? { "idempotency-key": idem } : {}), "stripe-version": "2024-06-20" },
    body: body ? form(body).toString() : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(`Stripe: ${j.error?.message || res.status}`), { status: res.status >= 500 ? 502 : 400 });
  return j;
}

/** Create the Stripe product + recurring price for a plan (once; the price id is kept on the plan). */
export async function syncPlanToStripe(planId, by = "ти") {
  const plan = db.prepare("SELECT * FROM saas_plans WHERE id = ?").get(planId);
  if (!plan) throw Object.assign(new Error("Няма такъв план."), { status: 404 });
  if (plan.stripe_price_id) return { priceId: plan.stripe_price_id, existed: true };
  const product = listProducts().find((p) => p.id === plan.product_id);
  const sp = await stripe("POST", "/v1/products", { name: `${product?.name || "NEXORA"} — ${plan.name}`, metadata: { nexora_plan: plan.id } }, { idem: `nexora-product-${plan.id}` });
  const price = await stripe("POST", "/v1/prices", { product: sp.id, currency: "eur", unit_amount: plan.price_cents, recurring: { interval: plan.interval === "year" ? "year" : "month" }, metadata: { nexora_plan: plan.id } }, { idem: `nexora-price-${plan.id}` });
  db.prepare("UPDATE saas_plans SET stripe_price_id = ? WHERE id = ?").run(price.id, plan.id);
  audit("info", "saas", `План „${plan.name}“ е създаден в Stripe (${price.id}) от ${by}`);
  return { priceId: price.id, existed: false };
}

/** A Checkout link for a client: an existing LeadPilot workspace or a new one created after payment. */
export async function createCheckout({ planId, email, tenantName = "", tenantId = null, trialDays = 0 }, by = "ти") {
  const plan = db.prepare("SELECT * FROM saas_plans WHERE id = ? AND active = 1").get(planId);
  if (!plan) throw Object.assign(new Error("Няма такъв активен план."), { status: 404 });
  if (!plan.stripe_price_id) throw Object.assign(new Error("Планът още не е в Stripe — натисни „Създай в Stripe“."), { status: 409 });
  const e = String(email || "").trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(e)) throw Object.assign(new Error("Имейл на клиента."), { status: 400 });
  if (tenantId && !getTenant(tenantId)) throw Object.assign(new Error("Няма такъв клиент."), { status: 404 });
  if (!tenantId && String(tenantName).trim().length < 2) throw Object.assign(new Error("Име на фирмата (за новото пространство)."), { status: 400 });
  const id = uid(12);
  const trial = Math.max(0, Math.min(90, Number(trialDays) || 0));
  const s = await stripe("POST", "/v1/checkout/sessions", {
    mode: "subscription",
    customer_email: e,
    client_reference_id: id,
    line_items: [{ price: plan.stripe_price_id, quantity: 1 }],
    subscription_data: { ...(trial ? { trial_period_days: trial } : {}), metadata: { nexora_checkout: id, nexora_plan: plan.id } },
    metadata: { nexora_checkout: id },
    // the redirect only SHOWS a page; provisioning waits for the verified webhook
    success_url: `${base()}/lp/v1/checkout/done`,
    cancel_url: `${base()}/lp/v1/checkout/cancelled`,
  }, { idem: `nexora-checkout-${id}` });
  db.prepare("INSERT INTO saas_checkouts (id, session_id, plan_id, email, tenant_name, tenant_id, trial_days, status, url, created_by, created_at) VALUES (?,?,?,?,?,?,?, 'open', ?,?,?)").run(id, s.id, plan.id, e, String(tenantName).trim().slice(0, 80) || null, tenantId, trial, s.url, by, Date.now());
  audit("info", "saas", `Stripe Checkout за ${e} (${plan.name}${trial ? `, пробен ${trial} дни` : ""}) от ${by}`);
  bus.emit("saas.changed");
  return { id, url: s.url, sessionId: s.id, testMode: stripeTestMode() };
}
export const listCheckouts = () => db.prepare("SELECT * FROM saas_checkouts ORDER BY created_at DESC LIMIT 50").all();

const STATUS = { trialing: "trialing", active: "active", past_due: "past_due", unpaid: "past_due", paused: "paused", canceled: "cancelled", incomplete_expired: "cancelled" };
/** Verified events that go beyond payments (called by stripe.js after the signature check). */
export function applyLifecycleEvent(ev) {
  const o = ev?.data?.object || {};
  if (ev.type === "checkout.session.completed") {
    const c = db.prepare("SELECT * FROM saas_checkouts WHERE session_id = ? OR id = ?").get(o.id, o.client_reference_id || o.metadata?.nexora_checkout || "");
    if (!c) return { ignored: "непознат checkout" };
    if (c.status === "completed") return { duplicate: true };
    if (!["paid", "no_payment_required"].includes(o.payment_status)) return { ignored: `плащане: ${o.payment_status}` };
    const plan = db.prepare("SELECT * FROM saas_plans WHERE id = ?").get(c.plan_id);
    let tenantId = c.tenant_id, created = null;
    if (!tenantId) {
      created = createTenant({ name: c.tenant_name || c.email, ownerEmail: c.email }, "Stripe плащане");
      tenantId = created.tenant.id;
    }
    // a client who paid by hand until now: the manual subscription is closed, the Stripe one takes over
    const old = tenantSubscription(tenantId);
    if (old && old.provider !== "stripe") updateSubscription(old.id, { status: "cancelled", cancelReason: "заменен от абонамент през Stripe" }, "Stripe");
    const sub = createSubscription({ productId: plan.product_id, planId: plan.id, tenantId, customer: c.tenant_name || getTenant(tenantId)?.name || c.email, email: c.email, trialDays: c.trial_days || 0 }, "Stripe (проверено плащане)");
    db.prepare("UPDATE saas_subscriptions SET provider = 'stripe', provider_ref = ?, provider_customer = ? WHERE id = ?").run(o.subscription || null, o.customer || null, sub.id);
    db.prepare("UPDATE saas_checkouts SET status = 'completed', tenant_id = ?, customer_id = ?, subscription_id = ?, completed_at = ? WHERE id = ?").run(tenantId, o.customer || null, sub.id, Date.now(), c.id);
    audit("warn", "saas", `Нов платен клиент през Stripe: ${c.email} → ${getTenant(tenantId)?.name} (${plan.name})${created ? " — пространството е създадено; дай първата парола от LeadPilot › Потребители" : ""}`);
    bus.emit("saas.changed");
    bus.emit("leadpilot.changed");
    return { provisioned: tenantId, subscription: sub.id, newTenant: Boolean(created) };
  }
  if (ev.type === "customer.subscription.updated" || ev.type === "customer.subscription.created") {
    const s = db.prepare("SELECT * FROM saas_subscriptions WHERE provider = 'stripe' AND provider_ref = ?").get(o.id);
    if (!s) return { ignored: "не е свързан" };
    const want = STATUS[o.status];
    const priceId = o.items?.data?.[0]?.price?.id;
    const plan = priceId ? db.prepare("SELECT * FROM saas_plans WHERE stripe_price_id = ?").get(priceId) : null;
    const patch = {};
    if (plan && plan.id !== s.plan_id) patch.planId = plan.id;
    if (want && want !== s.status && s.status !== "cancelled") patch.status = want;
    if (!Object.keys(patch).length) return { ignored: "без промяна" };
    return updateSubscription(s.id, { ...patch, cancelReason: want === "cancelled" ? "прекратен в Stripe" : undefined }, "Stripe");
  }
  return null;
}

/** The client's own Stripe page (invoices, card, cancel) — for their subscription only. */
export async function billingPortal(subscriptionId, returnPath = "/portal/") {
  const s = getSubscription(subscriptionId);
  if (!s || s.provider !== "stripe" || !s.provider_customer) throw Object.assign(new Error("Абонаментът не се плаща през Stripe (плащанията са ръчни — пишете ни)."), { status: 409 });
  const p = await stripe("POST", "/v1/billing_portal/sessions", { customer: s.provider_customer, return_url: `${base()}${returnPath}` });
  return { url: p.url };
}

/** NEXORA vs Stripe: what differs (report; apply=true also takes Stripe's status — Stripe is the source of truth for payments). */
export async function reconcile({ apply = false, by = "ти" } = {}) {
  const local = db.prepare("SELECT * FROM saas_subscriptions WHERE provider = 'stripe' AND provider_ref IS NOT NULL").all();
  const remote = await stripe("GET", "/v1/subscriptions?status=all&limit=100");
  const byId = new Map((remote.data || []).map((x) => [x.id, x]));
  const diffs = [];
  for (const s of local) {
    const r = byId.get(s.provider_ref);
    if (!r) {
      diffs.push({ id: s.id, customer: s.customer, issue: "няма го в Stripe" });
      continue;
    }
    const want = STATUS[r.status];
    if (want && want !== s.status) {
      diffs.push({ id: s.id, customer: s.customer, issue: `NEXORA: ${s.status} · Stripe: ${r.status}` });
      if (apply && s.status !== "cancelled") updateSubscription(s.id, { status: want, cancelReason: want === "cancelled" ? "сверка със Stripe" : undefined }, `сверка (${by})`);
    }
  }
  const unknown = (remote.data || []).filter((r) => !local.some((s) => s.provider_ref === r.id)).map((r) => ({ stripe: r.id, status: r.status, issue: "в Stripe, но не е свързан в NEXORA" }));
  log(diffs.length || unknown.length ? "warn" : "info", "saas", `Сверка със Stripe: ${diffs.length} разлики, ${unknown.length} несвързани`);
  return { checked: local.length, diffs, unknown, applied: apply };
}
export function stripeStatus() {
  return { api: stripeApiConfigured(), testMode: stripeTestMode(), webhook: Boolean(process.env.STRIPE_WEBHOOK_SECRET), plans: db.prepare("SELECT id, name, stripe_price_id FROM saas_plans").all(), checkouts: listCheckouts().slice(0, 20) };
}
