// LeadPilot data rights — per client workspace (tenant):
//   • export: everything stored for ONE tenant as JSON (no password hashes, no session tokens)
//   • erase a contact: one end customer's inquiries and messages are deleted; their address stays on the opt-out list
//     (a suppression list, so they are never written to again) — the right to erasure
//   • delete a workspace: all its data, irreversibly, only by the NEXORA owner and only with the exact name typed;
//     billing records are kept for accounting but unlinked from the deleted workspace
//   • retention: inquiries (and their messages) older than settings.retentionDays are deleted by a daily job;
//     0 = keep until deleted. Audit entries older than the retention (min. 365 days) go too; expired sessions daily.
// Every query here filters by tenant_id; the isolation test checks all LeadPilot SQL for that.
import { db, tx } from "../core/db.js";
import { bus, log } from "../bus.js";
import { audit } from "../audit.js";
import { registerJob, ensureSchedule } from "../core/queue.js";
import { getTenant, listUsers, lpAudit, listTenants } from "./tenants.js";

const parseJ = (s) => {
  try {
    return s ? JSON.parse(s) : null;
  } catch {
    return s;
  }
};

/** Everything stored for one workspace, as plain data. */
export function exportTenant(tenantId, { by = "ти", userId = null } = {}) {
  const t = getTenant(tenantId);
  if (!t) throw new Error("Няма такъв клиент.");
  const q = (sql) => db.prepare(sql).all(tenantId);
  const out = {
    format: "nexora-leadpilot-export/1",
    exportedAt: new Date().toISOString(),
    tenant: { id: t.id, name: t.name, status: t.status, settings: t.settings, created_at: t.created_at },
    users: listUsers(tenantId), // no password hashes or salts
    inquiries: q("SELECT * FROM lp_inquiries WHERE tenant_id = ? ORDER BY received_at").map((r) => ({ ...r, ai: parseJ(r.ai), draft: parseJ(r.draft) })),
    knowledgeBase: q("SELECT id, title, content, updated_at FROM lp_kb WHERE tenant_id = ? ORDER BY updated_at"),
    messages: q("SELECT id, kind, to_addr, subject, body, status, approved_by, approved_at, provider, error, created_at, sent_at FROM comm_messages WHERE tenant_id = ? ORDER BY created_at"),
    optOuts: q("SELECT address, at, source FROM comm_optout WHERE tenant_id = ? ORDER BY at"),
    audit: q("SELECT action, detail, user_id, at FROM lp_audit WHERE tenant_id = ? ORDER BY at"),
    subscriptions: q("SELECT id, plan_id, status, price_cents, interval, started_at, current_period_end, cancelled_at FROM saas_subscriptions WHERE tenant_id = ?"),
  };
  lpAudit(tenantId, userId, "data.export", `${out.inquiries.length} запитвания · ${by}`);
  return out;
}

/** Delete one end customer's data in a workspace (right to erasure). The address stays opted out. */
export function eraseContact(tenantId, email, { by = "ти", userId = null } = {}) {
  const addr = String(email || "").trim().toLowerCase();
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(addr)) throw new Error("Невалиден имейл адрес.");
  if (!getTenant(tenantId)) throw new Error("Няма такъв клиент.");
  const r = tx(() => {
    const inq = db.prepare("DELETE FROM lp_inquiries WHERE tenant_id = ? AND lower(email) = ?").run(tenantId, addr).changes;
    const msg = db.prepare("DELETE FROM comm_messages WHERE tenant_id = ? AND to_addr = ?").run(tenantId, addr).changes;
    db.prepare("INSERT OR IGNORE INTO comm_optout (tenant_id, address, at, source) VALUES (?,?,?,?)").run(tenantId, addr, Date.now(), "изтриване на данни");
    return { inquiries: inq, messages: msg };
  });
  // the audit line does not repeat the address (it was erased)
  lpAudit(tenantId, userId, "data.erase_contact", `${r.inquiries} запитвания, ${r.messages} съобщения · ${by}`);
  bus.emit("leadpilot.changed", tenantId);
  return { ...r, optedOut: true };
}

/** Delete a whole workspace and all its data. Irreversible: the exact name must be typed. */
export function deleteTenant(tenantId, { confirmName, by = "ти" } = {}) {
  const t = getTenant(tenantId);
  if (!t) throw new Error("Няма такъв клиент.");
  if (String(confirmName || "").trim() !== t.name) throw new Error(`За изтриване напиши точното име на клиента („${t.name}“).`);
  const counts = tx(() => {
    const del = (table) => db.prepare(`DELETE FROM ${table} WHERE tenant_id = ?`).run(tenantId).changes;
    const c = { sessions: del("lp_sessions"), users: del("lp_users"), inquiries: del("lp_inquiries"), kb: del("lp_kb"), messages: del("comm_messages"), optOuts: del("comm_optout"), audit: del("lp_audit") };
    // billing history stays (accounting) but no longer points at the deleted workspace
    c.subscriptionsUnlinked = db.prepare("UPDATE saas_subscriptions SET tenant_id = NULL, customer = ?, email = '', status = CASE WHEN status IN ('active','trialing','past_due','paused') THEN 'cancelled' ELSE status END, cancelled_at = COALESCE(cancelled_at, ?), updated_at = ? WHERE tenant_id = ?").run("изтрит клиент", Date.now(), Date.now(), tenantId).changes;
    db.prepare("DELETE FROM lp_tenants WHERE id = ?").run(tenantId);
    return c;
  });
  audit("warn", "leadpilot", `ИЗТРИТ клиент „${t.name}“ с всичките му данни (${by}): ${Object.entries(counts).map(([k, v]) => `${k} ${v}`).join(", ")}`);
  bus.emit("leadpilot.changed");
  return { deleted: t.name, counts };
}

/** Apply each workspace's retention period. Returns what was deleted. */
export function applyRetention(now = Date.now()) {
  const out = [];
  db.prepare("DELETE FROM lp_sessions WHERE expires_at < ?").run(now);
  for (const t of listTenants()) {
    const days = Number(t.settings.retentionDays || 0);
    if (!days) continue;
    const cut = now - days * 86400e3;
    const r = tx(() => {
      const old = db.prepare("SELECT id FROM lp_inquiries WHERE tenant_id = ? AND received_at < ?").all(t.id, cut).map((x) => x.id);
      let messages = 0;
      for (const id of old) messages += db.prepare("DELETE FROM comm_messages WHERE tenant_id = ? AND json_extract(related, '$.inquiryId') = ?").run(t.id, id).changes;
      const inquiries = db.prepare("DELETE FROM lp_inquiries WHERE tenant_id = ? AND received_at < ?").run(t.id, cut).changes;
      const auditRows = db.prepare("DELETE FROM lp_audit WHERE tenant_id = ? AND at < ?").run(t.id, now - Math.max(365, days) * 86400e3).changes;
      return { inquiries, messages, audit: auditRows };
    });
    if (r.inquiries || r.messages || r.audit) {
      lpAudit(t.id, null, "data.retention", `срок ${days} дни: ${r.inquiries} запитвания, ${r.messages} съобщения, ${r.audit} записа в одита`);
      log("info", "leadpilot", `Срок за пазене (${t.name}, ${days} дни): изтрити ${r.inquiries} запитвания`);
      out.push({ tenant: t.id, ...r });
    }
  }
  if (out.length) bus.emit("leadpilot.changed");
  return { tenants: out };
}
registerJob("lp.retention", () => applyRetention(), { engine: "core" });
export const initRetentionSchedule = () => ensureSchedule({ id: "sys:lp-retention", label: "LeadPilot: срок за пазене на данни", engine: "core", jobType: "lp.retention", kind: "interval", everyMin: 24 * 60, enabled: true, system: true });
