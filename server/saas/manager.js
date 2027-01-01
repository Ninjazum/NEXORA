// SaaS Manager — the products you sell (LeadPilot first): plans, client subscriptions, payments, MRR / ARR / churn,
// operating costs, client health, onboarding, usage limits and tickets / feature requests / incidents.
// Money rules: MRR comes only from ACTIVE subscriptions (trials shown apart); "collected" comes only from payments
// that you recorded or that a VERIFIED payment-provider event confirmed — never from a plan price or a guess.
import { z } from "zod";
import { db, uid, tx, kvGet, kvSet } from "../core/db.js";
import { bus } from "../bus.js";
import { audit } from "../audit.js";
import { getBusiness, businessByType, recordMoney, businessFinance } from "../business/hub.js";
import { getTenant, listUsers } from "../leadpilot/tenants.js";

export const SUB_STATUS = { trialing: "Пробен период", active: "Активен", past_due: "Просрочено плащане", paused: "Пауза", cancelled: "Прекратен" };
const C = (eur) => Math.round(Number(eur) * 100);
const monthly = (s) => (s.interval === "year" ? s.price_cents / 12 : s.price_cents);
const json = (x, d) => (x ? JSON.parse(x) : d);

// ── products & plans ─────────────────────────────────────────
export const listProducts = () => db.prepare("SELECT * FROM saas_products ORDER BY created_at").all().map((p) => ({ ...p, roadmap: json(p.roadmap, []), plans: listPlans(p.id) }));
export const getProduct = (id) => listProducts().find((p) => p.id === id) || null;
export function createProduct({ name, description = "", businessId = null }, by = "ти") {
  if (String(name || "").trim().length < 2) throw new Error("Име на продукта.");
  if (businessId && !getBusiness(businessId)) throw new Error("Няма такъв бизнес.");
  const id = uid(10);
  db.prepare("INSERT INTO saas_products (id, business_id, name, description, status, created_at) VALUES (?,?,?,?, 'active', ?)").run(id, businessId, String(name).trim().slice(0, 80), String(description).slice(0, 1000), Date.now());
  audit("info", "saas", `Нов SaaS продукт „${name}“ (${by})`);
  bus.emit("saas.changed");
  return getProduct(id);
}
export function updateProduct(id, { name, description, status, roadmap }) {
  const p = getProduct(id);
  if (!p) throw new Error("Няма такъв продукт.");
  const rm = roadmap === undefined ? p.roadmap : z.array(z.object({ title: z.string().max(160), status: z.enum(["planned", "doing", "done"]).default("planned"), votes: z.number().int().min(0).default(0) })).max(50).parse(roadmap);
  db.prepare("UPDATE saas_products SET name = ?, description = ?, status = ?, roadmap = ? WHERE id = ?").run(String(name ?? p.name).slice(0, 80), String(description ?? p.description ?? "").slice(0, 1000), status && ["active", "retired"].includes(status) ? status : p.status, JSON.stringify(rm), id);
  bus.emit("saas.changed");
  return getProduct(id);
}
const Limits = z.object({ inquiriesPerMonth: z.number().int().min(0).max(1e7).nullable().default(null), users: z.number().int().min(1).max(1000).nullable().default(null) });
export const listPlans = (productId) => db.prepare("SELECT * FROM saas_plans WHERE product_id = ? ORDER BY price_cents").all(productId).map((p) => ({ ...p, priceEur: p.price_cents / 100, limits: json(p.limits, {}), active: Boolean(p.active) }));
export function createPlan(productId, { name, priceEur, interval = "month", limits = {} }) {
  if (!getProduct(productId)) throw new Error("Няма такъв продукт.");
  if (!["month", "year"].includes(interval)) throw new Error("Период: month или year.");
  const price = C(priceEur);
  if (!(price >= 0) || price > 1e9) throw new Error("Невалидна цена.");
  const id = uid(10);
  db.prepare("INSERT INTO saas_plans (id, product_id, name, price_cents, interval, limits, active, created_at) VALUES (?,?,?,?,?,?,1,?)").run(id, productId, String(name || "План").slice(0, 60), price, interval, JSON.stringify(Limits.parse(limits)), Date.now());
  bus.emit("saas.changed");
  return listPlans(productId).find((p) => p.id === id);
}
export function setPlanActive(planId, active) {
  db.prepare("UPDATE saas_plans SET active = ? WHERE id = ?").run(active ? 1 : 0, planId);
  bus.emit("saas.changed");
}

// ── subscriptions ────────────────────────────────────────────
const parseSub = (s) => s && { ...s, history: json(s.history, []), priceEur: s.price_cents / 100 };
export const getSubscription = (id) => parseSub(db.prepare("SELECT * FROM saas_subscriptions WHERE id = ?").get(id));
export const listSubscriptions = (productId = null) => db.prepare(`SELECT * FROM saas_subscriptions ${productId ? "WHERE product_id = ?" : ""} ORDER BY started_at DESC`).all(...(productId ? [productId] : [])).map(parseSub);
/** The current subscription of a LeadPilot client workspace (trialing / active / past_due count; cancelled does not). */
export const tenantSubscription = (tenantId) => parseSub(db.prepare("SELECT * FROM saas_subscriptions WHERE tenant_id = ? AND status IN ('trialing','active','past_due','paused') ORDER BY started_at DESC LIMIT 1").get(tenantId));
const hist = (s, text, by) => [...s.history, { at: Date.now(), text, by }].slice(-60);

export function createSubscription({ productId, planId, tenantId = null, customer = "", email = "", trialDays = 0, startsAt = null }, by = "ти") {
  const plan = listPlans(productId).find((p) => p.id === planId);
  if (!plan || !plan.active) throw new Error("Няма такъв активен план.");
  const t = tenantId ? getTenant(tenantId) : null;
  if (tenantId && !t) throw new Error("Няма такъв клиент в LeadPilot.");
  if (tenantId && tenantSubscription(tenantId)) throw new Error("Този клиент вече има абонамент — смени плана или го прекрати.");
  const name = String(customer || t?.name || "").trim();
  if (name.length < 2) throw new Error("Име на клиента.");
  const start = startsAt || Date.now();
  const trial = Math.max(0, Math.min(90, Number(trialDays) || 0));
  const id = uid(10);
  const status = trial ? "trialing" : "active";
  const periodEnd = trial ? start + trial * 86400e3 : addPeriod(start, plan.interval);
  db.prepare("INSERT INTO saas_subscriptions (id, product_id, plan_id, tenant_id, customer, email, status, price_cents, interval, provider, started_at, trial_end, current_period_end, history, updated_at) VALUES (?,?,?,?,?,?,?,?,?, 'manual', ?,?,?,?,?)").run(
    id, productId, planId, tenantId, name.slice(0, 120), String(email || "").slice(0, 160), status, plan.price_cents, plan.interval, start, trial ? start + trial * 86400e3 : null, periodEnd, JSON.stringify([{ at: Date.now(), text: `създаден: ${plan.name} ${plan.priceEur} €/${plan.interval === "year" ? "год." : "мес."}${trial ? ` · пробен ${trial} дни` : ""}`, by }]), Date.now(),
  );
  bus.emit("saas.changed");
  return getSubscription(id);
}
const addPeriod = (from, interval) => {
  const d = new Date(from);
  const day = d.getDate();
  d.setDate(1);
  interval === "year" ? d.setFullYear(d.getFullYear() + 1) : d.setMonth(d.getMonth() + 1);
  d.setDate(Math.min(day, new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate())); // 31 Jan → 28 Feb, not 3 March
  return d.getTime();
};
/** Your change of a subscription: status, plan (price snapshot), cancel with reason. */
export function updateSubscription(id, { status, planId, cancelReason }, by = "ти") {
  const s = getSubscription(id);
  if (!s) throw new Error("Няма такъв абонамент.");
  // check everything before the first write, so a refused change leaves nothing half done
  if (status && !SUB_STATUS[status]) throw new Error("Непознат статус.");
  if (s.status === "cancelled" && ((status && status !== s.status) || (planId && planId !== s.plan_id))) throw new Error("Прекратен абонамент не се връща — създай нов.");
  let h = s.history;
  if (planId && planId !== s.plan_id) {
    const p = listPlans(s.product_id).find((x) => x.id === planId && x.active);
    if (!p) throw new Error("Няма такъв активен план.");
    db.prepare("UPDATE saas_subscriptions SET plan_id = ?, price_cents = ?, interval = ? WHERE id = ?").run(p.id, p.price_cents, p.interval, id);
    h = [...h, { at: Date.now(), text: `план → ${p.name} ${p.priceEur} €`, by }];
  }
  if (status && status !== s.status) {
    db.prepare("UPDATE saas_subscriptions SET status = ?, cancelled_at = ?, cancel_reason = ? WHERE id = ?").run(status, status === "cancelled" ? Date.now() : null, status === "cancelled" ? String(cancelReason || "").slice(0, 300) : null, id);
    h = [...h, { at: Date.now(), text: `статус: ${SUB_STATUS[s.status]} → ${SUB_STATUS[status]}${cancelReason ? ` (${cancelReason})` : ""}`, by }];
  }
  // you reactivated a client whose paid period is over: the payment for the new period is due from today
  if (status === "active" && s.status !== "active" && s.provider !== "stripe" && s.current_period_end < Date.now()) db.prepare("UPDATE saas_subscriptions SET current_period_end = ? WHERE id = ?").run(Date.now(), id);
  db.prepare("UPDATE saas_subscriptions SET history = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(h.slice(-60)), Date.now(), id);
  bus.emit("saas.changed");
  return getSubscription(id);
}

// ── the calendar: trials end, unpaid periods become overdue ──
export const GRACE_DAYS = 3; // a bank transfer needs a few days
const DAY = 86400e3;
/**
 * Manual subscriptions follow the calendar. Stripe ones are left alone — there Stripe decides.
 * Nobody is charged, blocked or written to: the status becomes true and you see who to contact.
 */
export function advanceSubscriptions(now = Date.now()) {
  const changed = [];
  for (const s of listSubscriptions().filter((x) => x.provider !== "stripe" && ["trialing", "active"].includes(x.status))) {
    const trialOver = s.status === "trialing" && s.trial_end <= now;
    const unpaid = s.status === "active" && s.current_period_end + GRACE_DAYS * DAY < now;
    if (!trialOver && !unpaid) continue;
    if (!s.price_cents) {
      // a free plan has nothing to pay: the next period simply starts
      let end = s.current_period_end;
      while (end <= now) end = addPeriod(end, s.interval);
      db.prepare("UPDATE saas_subscriptions SET status = 'active', current_period_end = ?, updated_at = ? WHERE id = ?").run(end, now, s.id);
      continue;
    }
    const reason = trialOver ? "пробният период изтече, няма плащане" : `няма плащане ${GRACE_DAYS} дни след края на периода`;
    db.prepare("UPDATE saas_subscriptions SET status = 'past_due', history = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(hist(s, `статус: ${SUB_STATUS[s.status]} → ${SUB_STATUS.past_due} (${reason})`, "NEXORA (календар)")), now, s.id);
    changed.push({ id: s.id, customer: s.customer, priceEur: s.priceEur, reason });
    audit("warn", "saas", `${s.customer}: ${reason}`);
    bus.emit("saas.overdue", { id: `${s.id}:${s.current_period_end}`, subscriptionId: s.id, customer: s.customer, email: s.email, amountEur: s.priceEur, reason });
  }
  for (const p of listProducts()) snapshotMrr(p.id, now);
  if (changed.length) bus.emit("saas.changed");
  return { changed };
}

// one MRR figure a day, so growth is measured and not remembered
const dayOf = (t) => new Date(t).toLocaleDateString("sv-SE");
function snapshotMrr(productId, now) {
  const subs = listSubscriptions(productId);
  const active = subs.filter((s) => s.status === "active");
  const row = { day: dayOf(now), mrrEur: +(active.reduce((a, s) => a + monthly(s), 0) / 100).toFixed(2), active: active.length, pastDue: subs.filter((s) => s.status === "past_due").length };
  kvSet(`saas.mrr.${productId}`, [...kvGet(`saas.mrr.${productId}`, []).filter((x) => x.day !== row.day), row].slice(-800));
}
export const mrrHistory = (productId, days = 365) => kvGet(`saas.mrr.${productId}`, []).slice(-days);

/** What to do today, most urgent first. Facts from your own records — no guesses, nothing is sent. */
export function saasActions(now = Date.now()) {
  const out = [];
  const add = (weight, level, kind, title, why, ref = {}) => out.push({ weight, level, kind, title, why, ...ref });
  const days = (t) => Math.max(0, Math.round(Math.abs(t - now) / DAY));
  const eur = (c) => `${(c / 100).toFixed(2)} €`;
  for (const s of listSubscriptions()) {
    const ref = { subscriptionId: s.id, tenantId: s.tenant_id, amountEur: s.priceEur };
    const due = s.trial_end && s.current_period_end <= s.trial_end ? s.trial_end : s.current_period_end;
    if (s.status === "past_due") add(1000 + (due < now ? days(due) * 5 : 0) + s.price_cents / 100, "alert", "overdue", `${s.customer} дължи ${eur(s.price_cents)}`, due < now ? `${days(due)} дни след срока` : "последното плащане е неуспешно", ref);
    else if (s.status === "trialing" && s.trial_end - now < 3 * DAY) add(500 + s.price_cents / 100, "warn", "trial", `Пробният период на ${s.customer} ${s.trial_end <= now ? "изтече" : `изтича до ${days(s.trial_end)} дни`}`, "питай дали продължава и уговори плащането", ref);
    else if (s.status === "active" && s.provider !== "stripe" && s.price_cents && s.current_period_end - now < 3 * DAY) add(300 + s.price_cents / 100, "info", "renewal", `${s.customer}: следващо плащане ${eur(s.price_cents)}`, s.current_period_end <= now ? "периодът свърши, чака се плащане" : `срок до ${days(s.current_period_end)} дни`, ref);
  }
  for (const t of db.prepare("SELECT t.*, l.name AS tenant FROM saas_tickets t LEFT JOIN lp_tenants l ON l.id = t.tenant_id WHERE t.status = 'open' AND t.kind != 'feature'").all()) {
    const limit = { critical: 0, high: 1, normal: 3, low: 14 }[t.priority] * DAY;
    if (now - t.created_at >= limit) add(t.priority === "critical" ? 2000 : t.priority === "high" ? 800 : 200, t.priority === "critical" ? "alert" : "warn", "ticket", `${t.kind === "incident" ? "Инцидент" : "Проблем"}: ${t.title}`, `${t.tenant ? `${t.tenant} · ` : ""}${days(t.created_at) ? `отворен от ${days(t.created_at)} дни` : "отворен днес"}`, { ticketId: t.id, tenantId: t.tenant_id });
  }
  for (const { id } of db.prepare("SELECT DISTINCT tenant_id AS id FROM saas_subscriptions WHERE tenant_id IS NOT NULL AND status = 'active'").all()) {
    const h = clientHealth(id);
    if (h && h.score < 50) add(600 + (50 - h.score), "warn", "risk", `${h.name} може да се откаже (${h.score}/100)`, h.reasons.slice(0, 3).join(" · "), { tenantId: id });
  }
  return out.sort((a, b) => b.weight - a.weight).map(({ weight, ...x }) => x);
}

// ── payments: only what really happened ──────────────────────
/**
 * Record a payment. source "manual" = you saw the money arrive; "stripe" = a signature-verified webhook event.
 * The same provider reference is recorded once. A paid payment moves the period on and counts as ACTUAL revenue
 * of the product's business.
 */
export function recordPayment(subscriptionId, { amountEur, status = "paid", source = "manual", ref = null, note = "", at = null }, by = "ти") {
  const s = getSubscription(subscriptionId);
  if (!s) throw new Error("Няма такъв абонамент.");
  if (!["paid", "failed", "refunded"].includes(status)) throw new Error("Статус на плащане: paid, failed или refunded.");
  if (!["manual", "stripe"].includes(source)) throw new Error("Източник: manual или stripe.");
  const cents = C(amountEur);
  if (!(cents > 0)) throw new Error("Невалидна сума.");
  return tx(() => {
    if (ref && db.prepare("SELECT 1 FROM saas_payments WHERE ref = ?").get(ref)) return { duplicate: true };
    const id = uid(10);
    const when = at || Date.now();
    // the first payment is for the period the subscription already started with; only later ones add a period
    const first = !s.trial_end && !db.prepare("SELECT 1 FROM saas_payments WHERE subscription_id = ? AND status = 'paid'").get(s.id);
    const p = getProduct(s.product_id);
    const bizId = p?.business_id || businessByType("leadpilot")?.id;
    db.prepare("INSERT INTO saas_payments (id, subscription_id, amount_cents, status, source, ref, period, note, at) VALUES (?,?,?,?,?,?,?,?,?)").run(id, s.id, cents, status, source, ref, new Date(when).toISOString().slice(0, 7), String(note).slice(0, 300), when);
    let next = s.status;
    if (status === "paid") {
      next = s.status === "cancelled" ? "cancelled" : "active";
      db.prepare("UPDATE saas_subscriptions SET status = ?, current_period_end = ?, updated_at = ? WHERE id = ?").run(next, first && s.current_period_end > when ? s.current_period_end : addPeriod(Math.max(when, s.current_period_end || when), s.interval), Date.now(), s.id);
      if (bizId) recordMoney(bizId, { direction: "revenue", amountEur: cents / 100, nature: "actual", note: `${p?.name || "SaaS"}: ${s.customer}`, source: source === "stripe" ? "Stripe (проверено)" : `плащане, записано от ${by}`, day: new Date(when).toLocaleDateString("sv-SE") });
    } else if (status === "failed" && s.status === "active") {
      next = "past_due";
      db.prepare("UPDATE saas_subscriptions SET status = 'past_due', updated_at = ? WHERE id = ?").run(Date.now(), s.id);
    }
    // money given back lowers the real result of the business
    if (status === "refunded" && bizId) recordMoney(bizId, { direction: "expense", category: "other", amountEur: cents / 100, nature: "actual", note: `${p?.name || "SaaS"}: върнато на ${s.customer}`, source: source === "stripe" ? "Stripe (проверено)" : `възстановяване, записано от ${by}`, day: new Date(when).toLocaleDateString("sv-SE") });
    db.prepare("UPDATE saas_subscriptions SET history = ? WHERE id = ?").run(JSON.stringify(hist(getSubscription(s.id), `плащане ${status === "paid" ? "получено" : status === "failed" ? "неуспешно" : "върнато"}: ${cents / 100} € (${source})`, by)), s.id);
    bus.emit("saas.changed");
    bus.emit("saas.payment", { id, subscriptionId: s.id, customer: s.customer, amountEur: cents / 100, status, source, subscriptionStatus: next });
    return { id, status, subscriptionStatus: next };
  });
}
export const listPayments = (subscriptionId = null, limit = 200) => db.prepare(`SELECT * FROM saas_payments ${subscriptionId ? "WHERE subscription_id = ?" : ""} ORDER BY at DESC LIMIT ?`).all(...(subscriptionId ? [subscriptionId] : []), limit).map((p) => ({ ...p, amountEur: p.amount_cents / 100 }));

// ── metrics ──────────────────────────────────────────────────
export function productMetrics(productId) {
  const subs = listSubscriptions(productId);
  const active = subs.filter((s) => s.status === "active");
  const mrrC = active.reduce((a, s) => a + monthly(s), 0);
  const monthAgo = Date.now() - 30 * 86400e3;
  // churn = paying customers lost; a trial that never became a customer is not churn
  const paying = subs.filter((s) => s.status !== "trialing" && !(s.status === "cancelled" && s.trial_end && s.cancelled_at <= s.trial_end));
  const churned = paying.filter((s) => s.status === "cancelled" && s.cancelled_at >= monthAgo);
  const startedBefore = paying.filter((s) => s.started_at < monthAgo && (s.status !== "cancelled" || s.cancelled_at >= monthAgo));
  const atStart = startedBefore.length, lost = startedBefore.filter((s) => s.status === "cancelled").length; // the same group above and below the line
  const pays = db.prepare("SELECT p.* FROM saas_payments p JOIN saas_subscriptions s ON s.id = p.subscription_id WHERE s.product_id = ? AND p.at >= ?").all(productId, monthAgo);
  const collected = pays.filter((p) => p.status === "paid").reduce((a, p) => a + p.amount_cents, 0) - pays.filter((p) => p.status === "refunded").reduce((a, p) => a + p.amount_cents, 0);
  const prod = getProduct(productId);
  const biz = prod?.business_id ? getBusiness(prod.business_id) : businessByType("leadpilot");
  // growth = today against the snapshot of 30 days ago (or the oldest one, if there is at least a week of history)
  const hist30 = mrrHistory(productId, 800).filter((x) => x.day <= dayOf(monthAgo)).at(-1) || mrrHistory(productId, 31).find((x) => x.day <= dayOf(Date.now() - 7 * 86400e3)) || null;
  const mrrNow = mrrC / 100;
  const expected = subs.filter((s) => s.status === "active" && s.current_period_end <= Date.now() + 30 * 86400e3).reduce((a, s) => a + s.price_cents, 0) / 100;
  const churnRate = atStart ? lost / atStart : null;
  const costs = biz ? businessFinance(biz.id).actual.expenses : null;
  return {
    mrrEur: +(mrrC / 100).toFixed(2), arrEur: +((mrrC * 12) / 100).toFixed(2), activeCustomers: active.length, trialing: subs.filter((s) => s.status === "trialing").length, pastDue: subs.filter((s) => s.status === "past_due").length,
    arpaEur: active.length ? +(mrrC / active.length / 100).toFixed(2) : null, churned30: churned.length, churnRatePct: atStart ? +((lost / atStart) * 100).toFixed(1) : null,
    mrrChange: hist30 && { sinceDay: hist30.day, eur: +(mrrNow - hist30.mrrEur).toFixed(2), pct: hist30.mrrEur ? +(((mrrNow - hist30.mrrEur) / hist30.mrrEur) * 100).toFixed(1) : null },
    atRiskMrrEur: +(subs.filter((s) => s.status === "past_due").reduce((a, s) => a + monthly(s), 0) / 100).toFixed(2), // would come back if the overdue clients pay
    expected30Eur: +expected.toFixed(2), // renewals due in the next 30 days at today's prices — a forecast, never added to "collected"
    ltvEur: churnRate && atStart >= 10 && active.length ? +(mrrC / active.length / 100 / churnRate).toFixed(2) : null, // needs at least 10 clients to mean anything
    collected30Eur: collected / 100, operatingCostsMonthEur: costs, business: biz ? { id: biz.id, name: biz.name } : null,
    note: "MRR = само активни абонаменти (пробните са отделно). Събрано = само записани или проверени плащания. Разходи = реалните разходи на бизнеса този месец.",
  };
}

// ── client health & onboarding (LeadPilot tenants) ──────────
export function onboarding(tenantId) {
  const kb = db.prepare("SELECT COUNT(*) n FROM lp_kb WHERE tenant_id = ?").get(tenantId).n;
  const inq = db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ?").get(tenantId).n;
  const replied = db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ? AND first_response_at IS NOT NULL").get(tenantId).n;
  const users = listUsers(tenantId);
  const t = getTenant(tenantId);
  const steps = [
    { key: "login", label: "Първи вход и смяна на паролата", done: users.some((u) => u.last_login && !u.mustChange) },
    { key: "kb", label: "Попълнена база знания (поне 3 записа)", done: kb >= 3 },
    { key: "settings", label: "Подател и имейл за отговори в настройките", done: Boolean(t?.settings.replyTo) },
    { key: "form", label: "Формата е на сайта (първо запитване)", done: inq > 0 },
    { key: "reply", label: "Първи изпратен отговор", done: replied > 0 },
    { key: "team", label: "Добавен служител", done: users.length > 1 },
    { key: "catalog", label: "Ценоразпис (поне една услуга с цена) — за офертите", done: db.prepare("SELECT COUNT(*) n FROM lp_catalog WHERE tenant_id = ? AND active = 1").get(tenantId).n > 0 },
    { key: "verified", label: "Проверено, че формата е на сайта", done: Boolean(t?.settings?.formVerifiedAt) },
  ];
  return { steps, done: steps.filter((s) => s.done).length, total: steps.length };
}
export function clientHealth(tenantId) {
  const t = getTenant(tenantId);
  if (!t) return null;
  const sub = tenantSubscription(tenantId);
  const users = listUsers(tenantId);
  const lastLogin = Math.max(0, ...users.map((u) => u.last_login || 0));
  const inq30 = db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ? AND received_at > ?").get(tenantId, Date.now() - 30 * 86400e3).n;
  const waiting = db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ? AND status = 'awaiting_approval' AND received_at < ?").get(tenantId, Date.now() - 2 * 86400e3).n;
  const tickets = db.prepare("SELECT COUNT(*) n FROM saas_tickets WHERE tenant_id = ? AND status IN ('open','in_progress') AND kind IN ('ticket','incident')").get(tenantId).n;
  const ob = onboarding(tenantId);
  let score = 100;
  const why = [];
  const minus = (n, text) => (score -= n, why.push(`−${n} ${text}`));
  if (!sub) minus(20, "няма абонамент");
  else if (sub.status === "past_due") minus(30, "просрочено плащане");
  else if (sub.status === "paused") minus(20, "абонаментът е на пауза");
  if (!lastLogin || Date.now() - lastLogin > 14 * 86400e3) minus(20, "не е влизал повече от 14 дни");
  if (inq30 === 0) minus(20, "няма запитвания за 30 дни (формата работи ли?)");
  if (waiting) minus(Math.min(20, waiting * 5), `${waiting} запитвания чакат одобрение над 2 дни`);
  if (tickets) minus(Math.min(15, tickets * 5), `${tickets} отворени проблема`);
  if (ob.done < ob.total) minus(Math.min(15, (ob.total - ob.done) * 3), `първи стъпки ${ob.done}/${ob.total}`);
  score = Math.max(0, score);
  return { tenantId, name: t.name, status: t.status, score, level: score >= 75 ? "добро" : score >= 50 ? "внимание" : "риск", reasons: why, subscription: sub ? { id: sub.id, status: sub.status, priceEur: sub.priceEur, interval: sub.interval, periodEnd: sub.current_period_end } : null, lastLogin: lastLogin || null, inquiries30: inq30, onboarding: ob };
}

export { tenantLimits } from "./limits.js";

// ── tickets, feature requests, incidents ─────────────────────
export function createTicket({ productId, tenantId = null, kind = "ticket", title, body = "", priority = "normal" }) {
  if (!getProduct(productId)) throw new Error("Няма такъв продукт.");
  if (!["ticket", "feature", "incident"].includes(kind)) throw new Error("Вид: ticket, feature или incident.");
  if (!["low", "normal", "high", "critical"].includes(priority)) throw new Error("Приоритет.");
  if (String(title || "").trim().length < 3) throw new Error("Заглавие.");
  const id = uid(10);
  db.prepare("INSERT INTO saas_tickets (id, product_id, tenant_id, kind, title, body, status, priority, created_at, updated_at) VALUES (?,?,?,?,?,?, 'open', ?,?,?)").run(id, productId, tenantId, kind, String(title).slice(0, 160), String(body).slice(0, 4000), priority, Date.now(), Date.now());
  bus.emit("saas.changed");
  return db.prepare("SELECT * FROM saas_tickets WHERE id = ?").get(id);
}
export const listTickets = (productId) => db.prepare("SELECT t.*, l.name AS tenant FROM saas_tickets t LEFT JOIN lp_tenants l ON l.id = t.tenant_id WHERE t.product_id = ? ORDER BY CASE t.status WHEN 'open' THEN 0 WHEN 'in_progress' THEN 1 ELSE 2 END, t.created_at DESC").all(productId);
export function updateTicket(id, { status, priority, vote }) {
  const t = db.prepare("SELECT * FROM saas_tickets WHERE id = ?").get(id);
  if (!t) throw new Error("Няма такъв запис.");
  if (priority && !["low", "normal", "high", "critical"].includes(priority)) throw new Error("Приоритет.");
  db.prepare("UPDATE saas_tickets SET status = ?, priority = ?, votes = votes + ?, updated_at = ? WHERE id = ?").run(status && ["open", "in_progress", "done", "wontfix"].includes(status) ? status : t.status, priority || t.priority, vote ? 1 : 0, Date.now(), id);
  bus.emit("saas.changed");
}

/** The LeadPilot product exists once, linked to the LeadPilot business. */
export function seedLeadPilotProduct() {
  if (db.prepare("SELECT 1 FROM saas_products").get()) return;
  const b = businessByType("leadpilot");
  // the product only — prices and plans are YOUR decision (SaaS Manager › Планове)
  createProduct({ name: "LeadPilot", description: "Улавяне, класифициране и AI отговори на запитвания за малки фирми.", businessId: b?.id || null }, "NEXORA (начално създаване)");
}
