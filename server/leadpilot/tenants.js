// LeadPilot client workspaces (tenants). Each client company gets its own users, sessions, inquiries, knowledge base,
// settings, messages and audit log. Isolation is enforced HERE and in every query (tenant_id from the session, never
// from the request), not in the browser. Client users can never reach the owner's Command Center: separate cookie,
// separate path (/portal), separate password store.
import crypto from "node:crypto";
import { z } from "zod";
import { db, uid, tx } from "../core/db.js";
import { bus } from "../bus.js";
import { audit } from "../audit.js";
import { tenantLimits } from "../saas/limits.js";

const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64");
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
export const SESSION_COOKIE = "lp_session";
const TTL = 12 * 3600e3;

export const Settings = z.object({
  displayName: z.string().max(80).default(""), // shown to customers as the sender name
  replyTo: z.string().email().or(z.literal("")).default(""), // where customer replies go (the client's own mailbox)
  signature: z.string().max(600).default(""),
  languages: z.array(z.string().regex(/^[a-z]{2}$/)).min(1).max(20).default(["bg", "en"]), // form language(s); replies follow the customer's own language
  followUpDays: z.number().int().min(1).max(30).default(2),
  notifyEmails: z.array(z.string().email()).max(10).default([]), // employees notified about new inquiries
  allowedOrigins: z.array(z.string().max(200)).max(20).default([]), // websites allowed to embed the form ([] = any)
  autoSend: z.object({ enabled: z.boolean().default(false), categories: z.array(z.string().max(30)).max(10).default([]) }).default({ enabled: false, categories: [] }),
  businessHours: z.string().max(300).default(""),
  retentionDays: z.number().int().min(0).max(3650).default(0), // inquiries older than this are deleted daily (0 = keep until deleted)
  // bookings: weekly working hours (1 = Monday … 7 = Sunday → [["09:00","18:00"], …]), slot length, time zone
  schedule: z.partialRecord(z.enum(["1", "2", "3", "4", "5", "6", "7"]), z.array(z.tuple([z.string().regex(/^\d{2}:\d{2}$/), z.string().regex(/^\d{2}:\d{2}$/)])).max(4)).default({ 1: [["09:00", "18:00"]], 2: [["09:00", "18:00"]], 3: [["09:00", "18:00"]], 4: [["09:00", "18:00"]], 5: [["09:00", "18:00"]] }),
  slotMin: z.number().int().min(15).max(480).default(60),
  timezone: z.string().max(60).default("Europe/Sofia"),
  bookingReminders: z.boolean().default(false), // the client allows NEXORA to e-mail customers a reminder 24 h before a confirmed visit
  autoAssign: z.boolean().default(false), // new inquiries are given to employees in turn
  vatRate: z.number().min(0).max(30).default(20),
  quoteValidDays: z.number().int().min(1).max(120).default(14),
  inboundKey: z.string().max(64).default(""), // secret part of the inbound e-mail address (forwarding from the client's mailbox)
  siteUrl: z.string().max(300).default(""), // the client's website (form installation check)
  formVerifiedAt: z.number().nullable().default(null),
});
/** A tenant's settings with all defaults filled in (older tenants were created before some settings existed). */
export const settingsOf = (t) => Settings.parse(t?.settings || {});
const parseT = (r) => r && { ...r, settings: JSON.parse(r.settings) };
export const getTenant = (id) => parseT(db.prepare("SELECT * FROM lp_tenants WHERE id = ?").get(id));
export const tenantByFormKey = (key) => parseT(db.prepare("SELECT * FROM lp_tenants WHERE form_key = ?").get(String(key || "")));
export const listTenants = () => db.prepare("SELECT * FROM lp_tenants ORDER BY created_at").all().map(parseT);
export function lpAudit(tenantId, userId, action, detail = "") {
  db.prepare("INSERT INTO lp_audit (id, tenant_id, user_id, action, detail, at) VALUES (?,?,?,?,?,?)").run(uid(10), tenantId, userId, action, String(detail).slice(0, 400), Date.now());
}
export const tenantAudit = (tenantId, limit = 100) => db.prepare("SELECT a.*, u.email FROM lp_audit a LEFT JOIN lp_users u ON u.id = a.user_id WHERE a.tenant_id = ? ORDER BY at DESC LIMIT ?").all(tenantId, limit);

const tempPassword = () => crypto.randomBytes(12).toString("base64url"); // 16 chars, shown ONCE to whoever creates the user
const Email = z.string().trim().toLowerCase().email().max(160);

/** Create a client workspace and its first (owner) user. Returns the one-time password for that user. */
export function createTenant({ name, ownerEmail, ownerName = "", settings = {} }, by = "ти") {
  const n = String(name || "").trim();
  if (n.length < 2) throw new Error("Име на фирмата.");
  const s = Settings.parse({ displayName: n, ...settings });
  const id = uid(10);
  const formKey = crypto.randomBytes(18).toString("base64url");
  return tx(() => {
    db.prepare("INSERT INTO lp_tenants (id, name, status, form_key, settings, created_at, updated_at) VALUES (?,?, 'active', ?,?,?,?)").run(id, n.slice(0, 80), formKey, JSON.stringify(s), Date.now(), Date.now());
    const u = addUser(id, { email: ownerEmail, name: ownerName || n, role: "owner" }, by);
    audit("info", "leadpilot", `Нов клиент на LeadPilot „${n}“ (${by})`);
    bus.emit("leadpilot.changed");
    return { tenant: getTenant(id), user: u.user, tempPassword: u.tempPassword };
  });
}
export function updateTenant(id, { name, status, settings }, by = "ти") {
  const t = getTenant(id);
  if (!t) throw new Error("Няма такъв клиент.");
  const next = settings ? Settings.parse({ ...t.settings, ...settings, autoSend: { ...t.settings.autoSend, ...(settings.autoSend || {}) } }) : t.settings;
  const st = status ?? t.status;
  if (!["active", "suspended"].includes(st)) throw new Error("Статус: active или suspended.");
  db.prepare("UPDATE lp_tenants SET name = ?, status = ?, settings = ?, updated_at = ? WHERE id = ?").run(String(name ?? t.name).slice(0, 80), st, JSON.stringify(next), Date.now(), id);
  if (st !== t.status) {
    if (st === "suspended") db.prepare("DELETE FROM lp_sessions WHERE tenant_id = ?").run(id);
    audit("warn", "leadpilot", `Клиент „${t.name}“: ${st === "suspended" ? "спрян" : "активен"} (${by})`);
  }
  bus.emit("leadpilot.changed");
  return getTenant(id);
}
export function rotateFormKey(id) {
  if (!getTenant(id)) throw new Error("Няма такъв клиент.");
  db.prepare("UPDATE lp_tenants SET form_key = ?, updated_at = ? WHERE id = ?").run(crypto.randomBytes(18).toString("base64url"), Date.now(), id);
  return getTenant(id);
}

// ── users & sessions ─────────────────────────────────────────
const publicUser = (u) => u && { id: u.id, tenant_id: u.tenant_id, email: u.email, name: u.name, role: u.role, mustChange: Boolean(u.must_change), disabled: Boolean(u.disabled), last_login: u.last_login, created_at: u.created_at };
export const listUsers = (tenantId) => db.prepare("SELECT * FROM lp_users WHERE tenant_id = ? ORDER BY created_at").all(tenantId).map(publicUser);
export function addUser(tenantId, { email, name = "", role = "staff" }, by = "ти") {
  if (!getTenant(tenantId)) throw new Error("Няма такъв клиент.");
  const e = Email.parse(email);
  if (!["owner", "staff"].includes(role)) throw new Error("Роля: owner или staff.");
  if (db.prepare("SELECT 1 FROM lp_users WHERE email = ?").get(e)) throw new Error("Този имейл вече има достъп.");
  const lim = tenantLimits(tenantId);
  if (lim.users != null && db.prepare("SELECT COUNT(*) n FROM lp_users WHERE tenant_id = ?").get(tenantId).n >= lim.users) throw new Error(`Планът „${lim.plan}“ позволява до ${lim.users} потребители.`);
  const pw = tempPassword();
  const salt = crypto.randomBytes(16).toString("base64");
  const id = uid(10);
  db.prepare("INSERT INTO lp_users (id, tenant_id, email, name, role, salt, hash, must_change, created_at) VALUES (?,?,?,?,?,?,?,1,?)").run(id, tenantId, e, String(name).slice(0, 80) || e, role, salt, scrypt(pw, salt), Date.now());
  lpAudit(tenantId, null, "user.add", `${e} (${role}) от ${by}`);
  return { user: publicUser(db.prepare("SELECT * FROM lp_users WHERE id = ? AND tenant_id = ?").get(id, tenantId)), tempPassword: pw };
}
export function resetUserPassword(tenantId, userId, by = "ти") {
  const u = db.prepare("SELECT * FROM lp_users WHERE id = ? AND tenant_id = ?").get(userId, tenantId);
  if (!u) throw new Error("Няма такъв потребител.");
  const pw = tempPassword();
  const salt = crypto.randomBytes(16).toString("base64");
  db.prepare("UPDATE lp_users SET salt = ?, hash = ?, must_change = 1, failed = 0, locked_until = NULL WHERE id = ?").run(salt, scrypt(pw, salt), u.id);
  db.prepare("DELETE FROM lp_sessions WHERE user_id = ?").run(u.id);
  lpAudit(tenantId, null, "user.reset", `${u.email} от ${by}`);
  return { tempPassword: pw };
}
export function removeUser(tenantId, userId, byUserId = null) {
  const u = db.prepare("SELECT * FROM lp_users WHERE id = ? AND tenant_id = ?").get(userId, tenantId);
  if (!u) throw new Error("Няма такъв потребител.");
  if (u.role === "owner" && db.prepare("SELECT COUNT(*) n FROM lp_users WHERE tenant_id = ? AND role = 'owner' AND disabled = 0").get(tenantId).n <= 1) throw new Error("Последният собственик не може да се премахне.");
  db.prepare("DELETE FROM lp_sessions WHERE user_id = ?").run(u.id);
  db.prepare("DELETE FROM lp_users WHERE id = ? AND tenant_id = ?").run(u.id, tenantId);
  lpAudit(tenantId, byUserId, "user.remove", u.email);
}

export function login(email, password, ip = "") {
  let e;
  try {
    e = Email.parse(email);
  } catch {
    throw new Error("Грешен имейл или парола.");
  }
  const u = db.prepare("SELECT * FROM lp_users WHERE email = ?").get(e);
  // the same answer and roughly the same work whether or not the user exists
  const salt = u?.salt || "x".repeat(24);
  const ok = crypto.timingSafeEqual(Buffer.from(scrypt(String(password || ""), salt), "base64"), Buffer.from(u?.hash || scrypt("never", salt), "base64")) && Boolean(u);
  if (u?.locked_until && u.locked_until > Date.now()) throw new Error("Твърде много неуспешни опити — опитай след 15 минути.");
  if (!ok) {
    if (u) {
      const failed = u.failed + 1;
      db.prepare("UPDATE lp_users SET failed = ?, locked_until = ? WHERE id = ?").run(failed, failed >= 8 ? Date.now() + 15 * 60e3 : null, u.id);
      lpAudit(u.tenant_id, u.id, "login.fail", sha(ip).slice(0, 12));
    }
    throw new Error("Грешен имейл или парола.");
  }
  const t = getTenant(u.tenant_id);
  if (!t || t.status !== "active" || u.disabled) throw new Error("Достъпът е спрян. Свържи се с доставчика на услугата.");
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO lp_sessions (token_hash, user_id, tenant_id, created_at, expires_at) VALUES (?,?,?,?,?)").run(sha(token), u.id, u.tenant_id, Date.now(), Date.now() + TTL);
  db.prepare("UPDATE lp_users SET failed = 0, locked_until = NULL, last_login = ? WHERE id = ?").run(Date.now(), u.id);
  lpAudit(u.tenant_id, u.id, "login", sha(ip).slice(0, 12));
  return { token, user: publicUser(u), tenant: { id: t.id, name: t.name } };
}
export const logout = (token) => db.prepare("DELETE FROM lp_sessions WHERE token_hash = ?").run(sha(token || ""));
/** The session → { user, tenant } or null. The tenant comes from the session row — never from the request. */
export function sessionFor(token) {
  if (!token) return null;
  const s = db.prepare("SELECT * FROM lp_sessions WHERE token_hash = ? AND expires_at > ?").get(sha(token), Date.now());
  if (!s) return null;
  const u = db.prepare("SELECT * FROM lp_users WHERE id = ? AND tenant_id = ?").get(s.user_id, s.tenant_id);
  const t = getTenant(s.tenant_id);
  if (!u || u.disabled || !t || t.status !== "active") return null;
  return { user: publicUser(u), tenant: t };
}
export function changePassword(userId, tenantId, oldPw, newPw) {
  const u = db.prepare("SELECT * FROM lp_users WHERE id = ? AND tenant_id = ?").get(userId, tenantId);
  if (!u) throw new Error("Няма такъв потребител.");
  if (scrypt(String(oldPw || ""), u.salt) !== u.hash) throw new Error("Старата парола не е вярна.");
  if (String(newPw || "").length < 10) throw new Error("Новата парола трябва да е поне 10 символа.");
  const salt = crypto.randomBytes(16).toString("base64");
  db.prepare("UPDATE lp_users SET salt = ?, hash = ?, must_change = 0 WHERE id = ?").run(salt, scrypt(newPw, salt), u.id);
  db.prepare("DELETE FROM lp_sessions WHERE user_id = ?").run(u.id);
  lpAudit(tenantId, userId, "password.change");
}
export const sessionCookie = (token, secure) => `${SESSION_COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/portal; Max-Age=${TTL / 1000}${secure ? "; Secure" : ""}`;
export const clearSessionCookie = (secure) => `${SESSION_COOKIE}=; HttpOnly; SameSite=Strict; Path=/portal; Max-Age=0${secure ? "; Secure" : ""}`;
export const portalToken = (cookieHeader) => decodeURIComponent(String(cookieHeader || "").split(/;\s*/).find((c) => c.startsWith(`${SESSION_COOKIE}=`))?.slice(SESSION_COOKIE.length + 1) || "");
