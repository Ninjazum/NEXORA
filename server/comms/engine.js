// Communication Engine — every message NEXORA sends to a person goes through here.
//   • a customer-facing message (reply, proposal) is sent ONLY with a recorded approval (who, when) — or under an
//     automation the client explicitly enabled for that category
//   • each message has an idempotency key: the same reply / proposal is never sent twice
//   • opt-out list per workspace: an address that said "stop" is never written to again
//   • honest delivery status: sent · failed (provider refused) · unknown (the connection broke after sending — not
//     retried automatically, a human checks) · simulated (test transport NEXORA_MAIL_TRANSPORT=json — NOTHING left
//     the machine; never shown or counted as sent)
// Transports: Resend (RESEND_API_KEY) or SMTP (SMTP_HOST, SMTP_PORT, SMTP_USER, SMTP_PASS) — configured by you.
import nodemailer from "nodemailer";
import { db, uid } from "../core/db.js";
import { bus, log } from "../bus.js";

const RESEND_URL = () => process.env.NEXORA_RESEND_URL || "https://api.resend.com/emails";
export function mailTransport() {
  if (process.env.NEXORA_MAIL_TRANSPORT === "json") return { kind: "json", label: "тест (без изпращане)" };
  if (process.env.RESEND_API_KEY) return { kind: "resend", label: "Resend" };
  if (process.env.SMTP_HOST) return { kind: "smtp", label: `SMTP ${process.env.SMTP_HOST}` };
  return null;
}
export const mailFrom = () => process.env.MAIL_FROM || "";
export function mailStatus() {
  const t = mailTransport();
  return { configured: Boolean(t && (t.kind === "json" || mailFrom())), simulated: t?.kind === "json", transport: t?.label || null, from: mailFrom() || null, note: t?.kind === "json" ? "тестов режим: имейлите се СИМУЛИРАТ — нищо не се изпраща" : t ? (mailFrom() ? null : "липсва MAIL_FROM (адрес на подателя)") : "няма имейл доставчик: добави RESEND_API_KEY или SMTP_HOST/SMTP_USER/SMTP_PASS и MAIL_FROM в .env" };
}

const CUSTOMER_KINDS = ["reply", "proposal", "followup"];
const parse = (r) => r && { ...r, related: r.related ? JSON.parse(r.related) : null };
export const getMessage = (id) => parse(db.prepare("SELECT * FROM comm_messages WHERE id = ?").get(id));
export const listMessages = (tenantId, limit = 100) => db.prepare("SELECT * FROM comm_messages WHERE COALESCE(tenant_id,'') = ? ORDER BY created_at DESC LIMIT ?").all(tenantId || "", limit).map(parse);
const norm = (a) => String(a || "").trim().toLowerCase();
export const isOptedOut = (tenantId, address) => Boolean(db.prepare("SELECT 1 FROM comm_optout WHERE tenant_id = ? AND address = ?").get(tenantId || "", norm(address)));
export function optOut(tenantId, address, source = "ръчно") {
  db.prepare("INSERT OR IGNORE INTO comm_optout (tenant_id, address, at, source) VALUES (?,?,?,?)").run(tenantId || "", norm(address), Date.now(), String(source).slice(0, 60));
  bus.emit("comms.changed");
}
export const listOptOuts = (tenantId) => db.prepare("SELECT * FROM comm_optout WHERE tenant_id = ? ORDER BY at DESC").all(tenantId || "");

import { optOutFooter } from "../core/i18n.js";

/**
 * Create (or find) a message. approvedBy = who approved it now (null → stays a draft). Returns the message.
 * kind: reply | proposal | followup (customer-facing) · notification | test (to the owner / the client's own staff)
 */
export function createMessage({ tenantId = "", kind, to, subject, body, idemKey, related = null, approvedBy = null, lang = "bg", fromName = "", replyTo = "" }) {
  const dup = db.prepare("SELECT * FROM comm_messages WHERE idem_key = ?").get(idemKey);
  if (dup) return parse(dup);
  const addr = norm(to);
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(addr)) throw new Error("Невалиден имейл адрес на получателя.");
  const text = String(body || "").trim();
  if (text.length < 5) throw new Error("Празно съобщение.");
  const full = CUSTOMER_KINDS.includes(kind) ? text + optOutFooter(lang) : text;
  const id = uid(12);
  db.prepare("INSERT INTO comm_messages (id, tenant_id, channel, kind, to_addr, subject, body, status, idem_key, related, approved_by, approved_at, created_at) VALUES (?,?, 'email', ?,?,?,?,?,?,?,?,?,?)").run(
    id, tenantId || "", kind, addr, String(subject || "").slice(0, 200), full.slice(0, 20000), approvedBy ? "approved" : "draft", idemKey, JSON.stringify({ ...(related || {}), fromName, replyTo }), approvedBy, approvedBy ? Date.now() : null, Date.now(),
  );
  bus.emit("comms.changed");
  return getMessage(id);
}

async function deliver(m) {
  const t = mailTransport();
  if (!t) throw Object.assign(new Error(mailStatus().note), { permanent: true });
  const fromName = m.related?.fromName || "";
  const from = mailFrom() ? (fromName ? `${fromName.replace(/[<>"]/g, "")} <${mailFrom().replace(/^.*<|>.*$/g, "")}>` : mailFrom()) : "test@localhost";
  const replyTo = m.related?.replyTo || undefined;
  if (t.kind === "json") {
    const tr = nodemailer.createTransport({ jsonTransport: true });
    const info = await tr.sendMail({ from, to: m.to_addr, subject: m.subject, text: m.body, replyTo });
    return { id: info.messageId, provider: "json" };
  }
  if (t.kind === "resend") {
    const res = await fetch(RESEND_URL(), { method: "POST", headers: { authorization: `Bearer ${process.env.RESEND_API_KEY}`, "content-type": "application/json", "idempotency-key": m.idem_key.slice(0, 250) }, body: JSON.stringify({ from, to: [m.to_addr], subject: m.subject, text: m.body, ...(replyTo ? { reply_to: replyTo } : {}) }), signal: AbortSignal.timeout(20000) });
    const j = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error(`Resend ${res.status}: ${j.message || j.name || "отказ"}`), { permanent: res.status < 500 });
    return { id: j.id, provider: "resend" };
  }
  const tr = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT) || 587, secure: Number(process.env.SMTP_PORT) === 465, auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined, connectionTimeout: 15000, socketTimeout: 20000 });
  try {
    const info = await tr.sendMail({ from, to: m.to_addr, subject: m.subject, text: m.body, replyTo });
    return { id: info.messageId, provider: "smtp" };
  } catch (err) {
    // the server answered "no" → nothing was sent; a broken connection → we do not know
    throw Object.assign(new Error(`SMTP: ${err.message}`), { permanent: Boolean(err.responseCode && err.responseCode >= 400), unknown: !err.responseCode });
  }
}

/** Send an APPROVED message once. Never sends a draft, an opted-out address or the same message twice. */
export async function sendMessage(id) {
  const m = getMessage(id);
  if (!m) throw new Error("Няма такова съобщение.");
  if (m.status === "sent" || m.status === "simulated") return m;
  if (m.status !== "approved") throw new Error(m.status === "draft" ? "Съобщението не е одобрено." : `Съобщението е „${m.status}“ — не се праща автоматично отново.`);
  if (CUSTOMER_KINDS.includes(m.kind) && isOptedOut(m.tenant_id, m.to_addr)) {
    db.prepare("UPDATE comm_messages SET status = 'blocked', error = ? WHERE id = ?").run("адресът е отказал съобщения (opt-out)", id);
    bus.emit("comms.changed");
    throw new Error("Получателят е отказал съобщения — не е изпратено.");
  }
  // claim the message (no second worker can send it in parallel)
  if (db.prepare("UPDATE comm_messages SET status = 'sending' WHERE id = ? AND status = 'approved'").run(id).changes !== 1) return getMessage(id);
  try {
    const r = await deliver(m);
    if (r.provider === "json") {
      // the test transport delivers nowhere: record it as a simulation, never as "sent"
      db.prepare("UPDATE comm_messages SET status = 'simulated', provider = 'json', provider_id = ?, sent_at = NULL, error = ? WHERE id = ?").run(String(r.id || "").slice(0, 200), "симулация (тестов транспорт) — нищо не е изпратено", id);
      log("info", "comms", `Симулирано ${m.kind} до ${m.to_addr.replace(/(^.).*(@.*$)/, "$1…$2")} (тестов транспорт)`);
    } else {
      db.prepare("UPDATE comm_messages SET status = 'sent', provider = ?, provider_id = ?, sent_at = ?, error = NULL WHERE id = ?").run(r.provider, String(r.id || "").slice(0, 200), Date.now(), id);
      log("ok", "comms", `Изпратено ${m.kind} до ${m.to_addr.replace(/(^.).*(@.*$)/, "$1…$2")}`);
    }
  } catch (err) {
    const status = err.unknown ? "unknown" : "failed";
    db.prepare("UPDATE comm_messages SET status = ?, error = ? WHERE id = ?").run(status, err.message.slice(0, 300), id);
    log("warn", "comms", `Съобщение ${id}: ${status === "unknown" ? "неизвестен изход" : "неуспешно"} — ${err.message}`);
  }
  bus.emit("comms.changed");
  return getMessage(id);
}
/** A failed message can be retried by a person (approval stays recorded); an "unknown" one only after checking. */
export function retryMessage(id, by) {
  const m = getMessage(id);
  if (!m || !["failed", "unknown"].includes(m.status)) throw new Error("Повторно се праща само неуспешно съобщение.");
  db.prepare("UPDATE comm_messages SET status = 'approved', error = NULL, approved_by = ?, approved_at = ? WHERE id = ?").run(`${m.approved_by} → повторно ${by}`, Date.now(), id);
  return sendMessage(id);
}
