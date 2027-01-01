// Inbound e-mail for LeadPilot — the client forwards their mailbox (or an inbound e-mail service posts it) to a
// secret address: POST /lp/v1/inbound/<key>. Understands Postmark, Mailgun, SendGrid-style and plain JSON.
//   • a reply from a customer we already talk to (same address, inquiry not closed, last 60 days) joins that
//     conversation; anything else becomes a new inquiry (source: e-mail) and goes through the same AI processing
//   • "стоп" / "unsubscribe" in a reply → the address is opted out at once
//   • the e-mail body is DATA: it reaches the AI only as an untrusted, redacted customer message
//   • each e-mail is taken once (Message-ID), size-limited, and only for an active workspace
import { db, uid } from "../core/db.js";
import { bus } from "../bus.js";
import { enqueue } from "../core/queue.js";
import { lpAudit, settingsOf } from "./tenants.js";
import { optOut } from "../comms/engine.js";

const addr = (s) => String(s || "").match(/[^\s<>"',;]+@[^\s<>"',;]+\.[^\s<>"',;]+/)?.[0]?.toLowerCase() || "";
const nameOf = (s) => String(s || "").replace(/<[^>]*>/, "").replace(/"/g, "").trim().slice(0, 80);
/** The fields we need from the common inbound formats. */
export function parseInbound(b = {}) {
  const from = b.From || b.from || b.sender || b.envelope?.from || "";
  const subject = b.Subject || b.subject || "";
  let text = b.TextBody || b["stripped-text"] || b["body-plain"] || b.text || b.body || "";
  if (!text && (b.HtmlBody || b["body-html"] || b.html)) text = String(b.HtmlBody || b["body-html"] || b.html).replace(/<style[\s\S]*?<\/style>|<script[\s\S]*?<\/script>/gi, " ").replace(/<[^>]+>/g, " ");
  const messageId = b.MessageID || b["Message-Id"] || b["message-id"] || b.messageId || (Array.isArray(b.Headers) ? b.Headers.find((h) => /^message-id$/i.test(h.Name))?.Value : "") || "";
  return { email: addr(from), name: nameOf(b.FromName || from), subject: String(subject).slice(0, 200), text: String(text).replace(/\r/g, "").trim(), messageId: String(messageId).slice(0, 300) };
}
/** Drop the quoted earlier conversation (lines starting with ">" and everything after "On … wrote:"). */
export function stripQuoted(text) {
  const lines = String(text).split("\n");
  const cut = lines.findIndex((l) => /^(On .+ wrote:|На .+ написа:|-----Original Message-----|От: .+|From: .+)$/i.test(l.trim()));
  return (cut > 0 ? lines.slice(0, cut) : lines).filter((l) => !l.trim().startsWith(">")).join("\n").trim();
}
// (\b does not work with Cyrillic in JS regexes: the word ends at a space, punctuation or the end of the text)
const STOP = /^\s*(стоп|stop|unsubscribe|отпиши|не ми пишете|remove me)(?=$|[\s.,!;:])/i;

export function receiveInbound(key, body) {
  const t = db.prepare("SELECT * FROM lp_tenants WHERE json_extract(settings, '$.inboundKey') = ?").get(String(key || ""));
  if (!t || !String(key || "").length || t.status !== "active") throw Object.assign(new Error("Няма такъв входящ адрес."), { status: 404 });
  const tenant = { ...t, settings: JSON.parse(t.settings) };
  const m = parseInbound(body);
  if (!m.email) throw Object.assign(new Error("Липсва подател."), { status: 400 });
  const text = stripQuoted(m.text).slice(0, 20000);
  if (text.length < 2) throw Object.assign(new Error("Празно писмо."), { status: 400 });
  const ref = m.messageId ? `mail:${m.messageId}` : `mailh:${m.email}|${m.subject}|${text.slice(0, 200)}`;
  if (db.prepare("SELECT 1 FROM lp_thread WHERE tenant_id = ? AND provider_ref = ?").get(t.id, ref) || db.prepare("SELECT 1 FROM lp_inquiries WHERE tenant_id = ? AND idem_key = ?").get(t.id, ref)) return { duplicate: true };
  // never e-mail ourselves into a loop: the workspace's own reply-to / notify addresses are ignored
  const S = settingsOf(tenant);
  if ([S.replyTo, ...S.notifyEmails].filter(Boolean).map((x) => x.toLowerCase()).includes(m.email)) return { ignored: "собствен адрес" };
  if (STOP.test(text)) {
    optOut(t.id, m.email, "отговор „стоп“ по имейл");
    lpAudit(t.id, null, "inbound.optout", "");
    return { optedOut: true };
  }
  const open = db.prepare("SELECT id FROM lp_inquiries WHERE tenant_id = ? AND email = ? AND stage NOT IN ('won','lost') AND status NOT IN ('spam','closed') AND received_at > ? ORDER BY received_at DESC LIMIT 1").get(t.id, m.email, Date.now() - 60 * 86400e3);
  if (open) {
    db.prepare("INSERT INTO lp_thread (id, tenant_id, inquiry_id, direction, channel, from_addr, subject, body, provider_ref, by, at) VALUES (?,?,?, 'in', 'email', ?,?,?,?, 'клиент', ?)").run(uid(10), t.id, open.id, m.email, m.subject, text, ref, Date.now());
    db.prepare("UPDATE lp_inquiries SET status = CASE WHEN status IN ('replied','awaiting_approval') THEN 'customer_replied' ELSE status END, updated_at = ? WHERE id = ? AND tenant_id = ?").run(Date.now(), open.id, t.id);
    lpAudit(t.id, null, "inbound.reply", open.id);
    bus.emit("leadpilot.changed", t.id);
    return { thread: open.id };
  }
  const id = uid(12);
  const now = Date.now();
  db.prepare("INSERT INTO lp_inquiries (id, tenant_id, name, email, phone, message, page_url, lang, status, idem_key, ip_hash, received_at, updated_at, source) VALUES (?,?,?,?,?,?,?,?, 'new', ?, '', ?, ?, 'email')").run(id, t.id, m.name || null, m.email, null, `${m.subject ? `${m.subject}\n\n` : ""}${text}`.slice(0, 8000), "", null, ref, now, now);
  lpAudit(t.id, null, "inquiry.email", id);
  enqueue("lp.process", { id, tenantId: t.id }, { idemKey: `lp:${id}`, maxAttempts: 6, source: "LeadPilot имейл" });
  bus.emit("leadpilot.inquiry", { tenantId: t.id, id });
  return { inquiry: id };
}
