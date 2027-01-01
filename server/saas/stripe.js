// Stripe → NEXORA, one direction only, and only if you set STRIPE_WEBHOOK_SECRET: a signature-verified webhook
// updates subscriptions you linked to a Stripe subscription id. NEXORA never calls Stripe, never charges anyone and
// never marks money as received without such an event (or your own entry).
import crypto from "node:crypto";
import { db } from "../core/db.js";
import { log } from "../bus.js";
import { audit } from "../audit.js";
import { recordPayment, updateSubscription } from "./manager.js";
import { applyLifecycleEvent } from "./stripe-api.js";

const secret = () => String(process.env.STRIPE_WEBHOOK_SECRET || "").trim();
export const stripeConfigured = () => secret().length > 10;

/** Verify Stripe's "Stripe-Signature: t=…,v1=…" over the RAW body (5-minute tolerance). */
export function verifyStripe(raw, header, now = Date.now()) {
  if (!stripeConfigured()) throw Object.assign(new Error("Stripe не е настроен (STRIPE_WEBHOOK_SECRET)."), { status: 404 });
  const parts = Object.fromEntries(String(header || "").split(",").map((p) => p.split("=")).filter((p) => p.length === 2).map(([k, v]) => [k.trim(), v.trim()]));
  const all = String(header || "").split(",").filter((p) => p.trim().startsWith("v1=")).map((p) => p.trim().slice(3));
  const t = Number(parts.t);
  if (!t || !all.length) throw Object.assign(new Error("липсва подпис"), { status: 400 });
  if (Math.abs(now / 1000 - t) > 300) throw Object.assign(new Error("подписът е твърде стар"), { status: 400 });
  const expected = crypto.createHmac("sha256", secret()).update(`${t}.${raw}`).digest("hex");
  const ok = all.some((v) => v.length === expected.length && crypto.timingSafeEqual(Buffer.from(v), Buffer.from(expected)));
  if (!ok) throw Object.assign(new Error("грешен подпис"), { status: 400 });
  return JSON.parse(raw);
}

const subByRef = (ref) => db.prepare("SELECT * FROM saas_subscriptions WHERE provider = 'stripe' AND provider_ref = ?").get(String(ref || ""));
/** Apply one verified event. Unknown subscriptions and non-EUR money are ignored (logged), never guessed. */
export function applyStripeEvent(ev) {
  // checkout completed (provisioning), subscription status / plan changes
  const life = applyLifecycleEvent(ev);
  if (life && !(life.ignored && ev.type === "customer.subscription.updated" && life.ignored === "не е свързан")) return life;
  const o = ev?.data?.object || {};
  const subRef = o.subscription || (ev.type?.startsWith("customer.subscription") ? o.id : null);
  const s = subByRef(subRef);
  if (!s) {
    // Stripe may deliver the first invoice before checkout.session.completed. Refuse it for now: Stripe sends it again,
    // and by then the subscription is linked. Answering "ok" here would lose the client's first payment.
    const checkout = (o.subscription_details?.metadata || o.parent?.subscription_details?.metadata)?.nexora_checkout;
    if (ev.type?.startsWith("invoice.") && checkout && db.prepare("SELECT 1 FROM saas_checkouts WHERE id = ? AND status = 'open'").get(checkout)) throw Object.assign(new Error("плащането дойде преди потвърждението на Checkout — Stripe ще го прати отново"), { status: 409 });
    log("info", "saas", `Stripe ${ev.type}: абонамент ${subRef || "?"} не е свързан в NEXORA — пропуснато`);
    return { ignored: "не е свързан" };
  }
  if (["invoice.paid", "invoice.payment_succeeded", "invoice.payment_failed"].includes(ev.type)) {
    if (String(o.currency || "").toLowerCase() !== "eur") {
      log("warn", "saas", `Stripe ${ev.type}: валута ${o.currency} — NEXORA записва само EUR; провери ръчно`);
      return { ignored: "валута" };
    }
    const paid = ev.type !== "invoice.payment_failed";
    if (!paid) audit("warn", "saas", `Неуспешно плащане по Stripe: ${s.customer} (${(o.amount_due || 0) / 100} €) — Stripe прави повторни опити и праща напомняния на клиента сам`);
    const cents = paid ? o.amount_paid : o.amount_due;
    if (!(cents > 0)) return { ignored: "нулева сума" };
    return recordPayment(s.id, { amountEur: cents / 100, status: paid ? "paid" : "failed", source: "stripe", ref: `stripe:${o.id}:${paid ? "paid" : "failed"}`, note: `фактура ${o.number || o.id}`, at: (o.status_transitions?.paid_at || ev.created || Date.now() / 1000) * 1000 }, "Stripe");
  }
  if (ev.type === "customer.subscription.deleted") return updateSubscription(s.id, { status: "cancelled", cancelReason: "прекратен в Stripe" }, "Stripe");
  if (ev.type === "customer.subscription.updated" && o.status === "past_due" && s.status === "active") return updateSubscription(s.id, { status: "past_due" }, "Stripe");
  return { ignored: ev.type };
}
export function stripeWebhook(raw, header) {
  const ev = verifyStripe(raw, header);
  const r = applyStripeEvent(ev);
  if (r?.id || r?.status) audit("info", "saas", `Stripe ${ev.type} (${ev.id}) е приложено`);
  return r;
}
