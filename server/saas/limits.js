// Plan limits of a LeadPilot workspace (from its current subscription). Kept free of other imports so LeadPilot can
// check limits without a circular dependency. null = no limit.
import { db } from "../core/db.js";

export function tenantLimits(tenantId) {
  const sub = db.prepare("SELECT * FROM saas_subscriptions WHERE tenant_id = ? AND status IN ('trialing','active','past_due','paused') ORDER BY started_at DESC LIMIT 1").get(tenantId);
  if (!sub) return { inquiriesPerMonth: null, users: null, plan: null, status: null };
  const plan = db.prepare("SELECT * FROM saas_plans WHERE id = ?").get(sub.plan_id);
  const l = plan?.limits ? JSON.parse(plan.limits) : {};
  return { inquiriesPerMonth: l.inquiriesPerMonth ?? null, users: l.users ?? null, plan: plan?.name || null, status: sub.status };
}
/** Inquiries received this calendar month (spam not counted). */
export const inquiriesThisMonth = (tenantId) => {
  const d = new Date();
  return db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE tenant_id = ? AND status != 'spam' AND received_at >= ?").get(tenantId, new Date(d.getFullYear(), d.getMonth(), 1).getTime()).n;
};
