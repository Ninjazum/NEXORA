// Supplier order reconciliation and tracking sync.
// For every Shopify order that has a CJ order: refresh the CJ status, push new tracking numbers to Shopify
// (through the Autopilot action shopify.add_tracking — Shopify e-mails the customer), and flag anything a human must do.
// NEXORA never pays CJ orders and never cancels them on its own.
import { kvGet, kvSet } from "../core/db.js";
import { requestAction } from "../core/policy.js";
import { addTask, listTasks } from "../tasks.js";
import { bus } from "../bus.js";
import { allOrders, setOrderSupplier } from "./shopify.js";
import { supplierOrderStatus } from "./suppliers.js";

const UNPAID = /CREATED|IN_CART|UNPAID|WAIT_?PAY|PENDING/i;
const CANCELLED = /CANCEL/i;

export async function reconcileSupplierOrders({ now = Date.now() } = {}) {
  const issues = [];
  const out = { checked: 0, trackingRequested: 0, issues };
  const issue = (level, order, text) => issues.push({ level, order, text });
  for (const o of allOrders()) {
    if (!o.supplier?.orderId) {
      // paid, not fulfilled, no supplier order for over two days → probably stuck
      if (!o.cancelled && o.financial === "PAID" && /UNFULFILLED/.test(o.fulfillment || "") && now - Date.parse(o.createdAt) > 48 * 3600_000) issue("warn", o.name, "платена преди 2+ дни, няма поръчка към доставчик");
      continue;
    }
    if (o.supplier.trackingPushed && (o.cancelled || /FULFILLED/.test(o.fulfillment || ""))) continue;
    out.checked++;
    let st = o.supplier;
    try {
      st = { ...o.supplier, ...(await supplierOrderStatus(o.supplier.orderId)) };
      setOrderSupplier(o.storeId, o.id, { status: st.status, trackNumber: st.trackNumber, logisticName: st.logisticName, trackUrl: st.trackUrl, amount: st.amount, checkedAt: now });
    } catch (err) {
      issue("warn", o.name, `CJ статус: ${err.message}`);
      continue;
    }
    const age = now - (o.supplier.createdAt || Date.parse(o.createdAt));
    if (UNPAID.test(st.status || "") && age > 12 * 3600_000) issue("alert", o.name, `CJ поръчка ${o.supplier.orderId} не е платена от ${(age / 3600_000).toFixed(0)} ч. — плати я в CJ`);
    if (CANCELLED.test(st.status || "")) issue("alert", o.name, `CJ поръчка ${o.supplier.orderId} е отказана от доставчика`);
    if ((o.cancelled || (o.refunded > 0 && o.refunded >= o.total - 0.01)) && !CANCELLED.test(st.status || "")) issue("alert", o.name, `поръчката е отказана/възстановена в Shopify, а CJ поръчка ${o.supplier.orderId} е активна — откажи я в CJ`);
    if (st.amount && o.supplier.estCost && st.amount > o.supplier.estCost * 1.15) issue("warn", o.name, `CJ сума ${st.amount} > очакваните ${o.supplier.estCost} (+${(((st.amount - o.supplier.estCost) / o.supplier.estCost) * 100).toFixed(0)}%)`);
    if (st.trackNumber && !o.supplier.trackingPushed && !o.cancelled) {
      const r = await requestAction("shopify.add_tracking", { storeId: o.storeId, orderId: o.id, orderName: o.name, number: st.trackNumber, company: st.logisticName || "Other", url: st.trackUrl || null }, { trigger: "auto", requestedBy: "Tracking Sync", idemKey: `trk:${o.id}:${st.trackNumber}` }).catch((e) => ({ status: "error", reason: e.message }));
      if (["executed", "awaiting_approval"].includes(r.status)) out.trackingRequested++;
    }
  }
  const prev = kvGet("fulfillment.reconcile", { issues: [] });
  kvSet("fulfillment.reconcile", { at: now, ...out });
  const open = new Set(listTasks().filter((t) => t.status !== "done").map((t) => t.title));
  for (const i of issues.filter((x) => x.level === "alert")) {
    const title = `Поръчки: ${i.order} — ${i.text}`.slice(0, 180);
    if (!open.has(title) && !prev.issues.some((p) => p.order === i.order && p.text === i.text)) addTask({ title, dept: "commerce", priority: "high", createdBy: "Supplier Reconciliation" });
  }
  bus.emit("commerce.changed", "orders");
  return out;
}
export const lastSupplierReconcile = () => kvGet("fulfillment.reconcile", null);
