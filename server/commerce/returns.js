// Returns & refunds. A return case moves requested → approved → received → refunded (or rejected / closed).
// Money only moves through the Autopilot action "shopify.refund": budget "refunds", idempotent per return,
// automatic only up to the policy limit (default 0 → always your approval), never above what Shopify suggests.
import { z } from "zod";
import { db, uid, execLog } from "../core/db.js";
import { getPolicy } from "../core/policy.js";
import { toBase, fxGuard, BASE } from "../core/money.js";
import { bus } from "../bus.js";
import { allOrders } from "./shopify.js";

export const REASONS = { damaged: "Повреден", wrong_item: "Грешен продукт", not_as_described: "Не отговаря на описанието", changed_mind: "Отказ (14 дни)", not_received: "Не е получен", other: "Друго" };
const STATUSES = ["requested", "approved", "received", "refund_pending", "refunded", "rejected", "closed"];

const parse = (r) => r && { ...r, items: JSON.parse(r.items), decision: r.decision ? JSON.parse(r.decision) : null, refund: r.refund ? JSON.parse(r.refund) : null };
export const getReturn = (id) => parse(db.prepare("SELECT * FROM returns WHERE id = ?").get(id));
export const listReturns = (limit = 200) => db.prepare("SELECT * FROM returns ORDER BY CASE status WHEN 'requested' THEN 0 WHEN 'approved' THEN 1 WHEN 'received' THEN 2 WHEN 'refund_pending' THEN 3 ELSE 4 END, created_at DESC LIMIT ?").all(limit).map(parse);
export const returnsForOrder = (orderId) => db.prepare("SELECT * FROM returns WHERE order_id = ?").all(orderId).map(parse);

export function findOrder(storeId, orderId) {
  const o = allOrders().find((x) => x.storeId === storeId && x.id === orderId);
  if (!o) throw new Error("Поръчката не е намерена — синхронизирай магазина.");
  return o;
}

const NewReturn = z.object({
  storeId: z.string(),
  orderId: z.string(),
  reason: z.enum(Object.keys(REASONS)),
  note: z.string().max(1000).optional().default(""),
  ticketId: z.string().nullable().optional(),
  items: z.array(z.object({ lineItemId: z.string(), quantity: z.number().int().min(1) })).optional(), // default: whole order
});

/** Open a return case. Validates quantities against the order and earlier returns. */
export function createReturn(raw) {
  const r = NewReturn.parse(raw);
  const o = findOrder(r.storeId, r.orderId);
  const already = new Map();
  for (const x of returnsForOrder(o.id).filter((x) => !["rejected", "closed"].includes(x.status))) for (const it of x.items) already.set(it.lineItemId, (already.get(it.lineItemId) || 0) + it.quantity);
  const wanted = r.items?.length ? r.items : o.items.map((li) => ({ lineItemId: li.id, quantity: li.quantity }));
  const items = wanted.map((w) => {
    const li = o.items.find((x) => x.id === w.lineItemId);
    if (!li) throw new Error(`Редът ${w.lineItemId} не е от тази поръчка.`);
    const left = li.quantity - (already.get(li.id) || 0);
    if (w.quantity > left) throw new Error(`„${li.title}“: могат да се върнат още ${left} бр.`);
    return { lineItemId: li.id, title: li.title, quantity: w.quantity, price: li.price };
  });
  if (!items.length) throw new Error("Няма какво да се върне по тази поръчка.");
  const id = uid(10);
  const now = Date.now();
  const amount = +items.reduce((s, i) => s + i.price * i.quantity, 0).toFixed(2);
  db.prepare("INSERT INTO returns (id, store_id, order_id, order_name, ticket_id, items, reason, note, status, refund_amount, currency, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?, 'requested', ?,?,?,?)").run(id, o.storeId, o.id, o.name, r.ticketId ?? null, JSON.stringify(items), r.reason, r.note, amount, o.currency, now, now);
  execLog("support", "return", "new", `Връщане ${o.name}: ${REASONS[r.reason]} · ${amount} ${o.currency}`, id);
  bus.emit("support.changed");
  return getReturn(id);
}

export function setReturnStatus(id, status, { by = "ти", note = "" } = {}) {
  if (!STATUSES.includes(status)) throw new Error("Невалиден статус.");
  const r = getReturn(id);
  if (!r) throw new Error("Няма такова връщане.");
  if (r.status === "refunded" && status !== "closed") throw new Error("Вече е възстановено.");
  const decision = ["approved", "rejected"].includes(status) ? JSON.stringify({ status, by, note, at: Date.now() }) : r.decision ? JSON.stringify(r.decision) : null;
  db.prepare("UPDATE returns SET status = ?, decision = ?, updated_at = ? WHERE id = ?").run(status, decision, Date.now(), id);
  execLog("support", "return", status, `Връщане ${r.order_name} → ${status} (${by})${note ? `: ${note}` : ""}`, id);
  bus.emit("support.changed");
  return getReturn(id);
}

export function recordRefund(id, refund) {
  db.prepare("UPDATE returns SET status = 'refunded', refund = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...refund, at: Date.now() }), Date.now(), id);
  bus.emit("support.changed");
}

/** Policy checks for a refund of a return case. Returns { block?, needsApproval?, amount, details }. */
export function refundCheck(ret, amount) {
  const P = getPolicy().limits.support;
  if (!ret) return { block: "няма такова връщане" };
  if (ret.status === "refunded") return { block: "вече е възстановено" };
  if (["rejected", "closed"].includes(ret.status)) return { block: `връщането е ${ret.status}` };
  if (!["approved", "received", "refund_pending"].includes(ret.status)) return { block: "първо одобри връщането" };
  let o;
  try {
    o = findOrder(ret.store_id, ret.order_id);
  } catch (err) {
    return { block: err.message };
  }
  if (!["PAID", "PARTIALLY_PAID", "PARTIALLY_REFUNDED"].includes(o.financial)) return { block: `плащането е „${o.financial}“` };
  const max = +ret.items.reduce((s, i) => s + i.price * i.quantity, 0).toFixed(2);
  const remaining = +(o.total - o.refunded).toFixed(2);
  if (!(amount > 0)) return { block: "сумата трябва да е положителна" };
  if (amount > max + 0.009) return { block: `сумата ${amount} е над стойността на върнатите артикули (${max})` };
  if (amount > remaining + 0.009) return { block: `сумата е над оставащото по поръчката (${remaining})` };
  const ageDays = (Date.now() - Date.parse(o.createdAt)) / 86400_000;
  // limits and the "refunds" budget are in EUR; the refund itself is in the order currency
  let amountEur;
  try {
    amountEur = +toBase(amount, o.currency).toFixed(2);
  } catch (err) {
    return { block: err.message };
  }
  const reasons = [];
  const fx = o.currency !== BASE ? fxGuard() : null;
  if (fx) reasons.push(fx);
  if (amountEur > P.autoRefundMax) reasons.push(`${amountEur} ${BASE} > автоматичен лимит ${P.autoRefundMax} ${BASE}`);
  if (ageDays > P.refundWindowDays) reasons.push(`поръчката е на ${ageDays.toFixed(0)} дни (срок ${P.refundWindowDays})`);
  if (["damaged", "wrong_item", "not_as_described"].includes(ret.reason) === false && ret.status !== "received") reasons.push("продуктът още не е получен обратно");
  return {
    amount,
    amountEur,
    details: { order: o.name, returnReason: REASONS[ret.reason], items: ret.items.map((i) => `${i.quantity}× ${i.title}`), amount, currency: o.currency, amountEur, orderAgeDays: +ageDays.toFixed(1) },
    needsApproval: reasons.length ? reasons.join("; ") : null,
  };
}
