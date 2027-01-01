// Customer support inbox: tickets from the intake webhook (Shopify Flow / contact form / e-mail parser) or pasted by hand.
// Each ticket is classified (deterministic rules), linked to its order, and gets a draft reply — from facts for
// "where is my order", from AI (budgeted, prompt-injection hardened) otherwise. Return / refund requests open a
// return case; money only moves through the Returns policy. NEXORA has no outbound e-mail: replies are copied by you.
import crypto from "node:crypto";
import { db, uid, kvGet, kvSet, claimOnce, finishOnce, execLog } from "../core/db.js";
import { bus } from "../bus.js";
import { allOrders } from "./shopify.js";

export const CATEGORIES = {
  tracking: { label: "Къде е поръчката", priority: "normal", words: ["къде", "пратка", "пристигн", "доставк", "tracking", "track", "where is", "not received", "не съм получил", "не е пристигнал", "shipping", "кога ще"] },
  damaged: { label: "Повреден / грешен продукт", priority: "high", words: ["счупен", "повреден", "дефект", "не работи", "грешен", "друг продукт", "damaged", "broken", "defect", "wrong item", "doesn't work", "not working"] },
  return: { label: "Връщане / замяна", priority: "normal", words: ["върна", "връщане", "замяна", "замен", "return", "exchange", "send back"] },
  refund: { label: "Възстановяване на пари", priority: "high", words: ["пари", "възстанов", "refund", "money back", "chargeback", "рекламаци"] },
  cancel: { label: "Отказ / промяна", priority: "high", words: ["откаж", "отмен", "промен", "адрес", "cancel", "change my order", "change address"] },
  product: { label: "Въпрос за продукт", priority: "low", words: ["размер", "цвят", "как се", "работи ли", "size", "color", "colour", "how does", "does it", "?"] },
};

/** Deterministic category: the first category (by priority of seriousness) whose words appear. */
export function classify(text) {
  const t = String(text || "").toLowerCase();
  for (const id of ["damaged", "refund", "cancel", "return", "tracking", "product"]) if (CATEGORIES[id].words.some((w) => t.includes(w))) return id;
  return "other";
}

const SLA_H = { high: 4, normal: 24, low: 48 };
const parse = (r) => r && { ...r };

export const getTicket = (id) => parse(db.prepare("SELECT * FROM tickets WHERE id = ?").get(id));
export function listTickets({ status = null, limit = 200 } = {}) {
  const rows = status ? db.prepare("SELECT * FROM tickets WHERE status = ? ORDER BY created_at DESC LIMIT ?").all(status, limit) : db.prepare("SELECT * FROM tickets ORDER BY CASE status WHEN 'open' THEN 0 WHEN 'drafted' THEN 1 WHEN 'waiting' THEN 2 ELSE 3 END, created_at DESC LIMIT ?").all(limit);
  return rows.map(parse);
}

function findOrder(text, orderName) {
  const num = String(orderName || String(text).match(/#\s?(\d{3,7})\b/)?.[1] || String(text).match(/\b(\d{4,7})\b/)?.[1] || "").replace(/\D/g, "");
  return num ? allOrders().find((o) => o.name.replace(/\D/g, "") === num) || null : null;
}

/** New ticket. `extId` (e.g. the form submission id) makes intake idempotent. */
export function createTicket({ channel = "manual", name = "", email = "", subject = "", message, orderName = "", extId = null }) {
  const text = String(message || "").slice(0, 6000);
  if (!text.trim()) throw new Error("Празно съобщение.");
  if (extId) {
    const ex = db.prepare("SELECT id FROM tickets WHERE ext_id = ?").get(String(extId));
    if (ex) return { ...getTicket(ex.id), duplicate: true };
  }
  const category = classify(`${subject} ${text}`);
  const priority = CATEGORIES[category]?.priority ?? "normal";
  const order = findOrder(`${subject} ${text}`, orderName);
  const id = uid(10);
  const now = Date.now();
  db.prepare("INSERT INTO tickets (id, ext_id, channel, name, email, subject, message, order_name, store_id, order_id, category, priority, status, due_at, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?, 'open', ?,?,?)").run(
    id, extId ? String(extId) : null, channel, String(name).slice(0, 120), String(email).slice(0, 200), String(subject).slice(0, 200), text,
    order?.name ?? (orderName ? String(orderName).slice(0, 30) : null), order?.storeId ?? null, order?.id ?? null, category, priority, now + SLA_H[priority] * 3600_000, now, now,
  );
  execLog("support", "ticket", "new", `Запитване (${CATEGORIES[category]?.label ?? "друго"})${order ? ` за ${order.name}` : ""}`, id);
  bus.emit("support.changed");
  return getTicket(id);
}

export function updateTicket(id, patch) {
  const t = getTicket(id);
  if (!t) throw new Error("Няма такова запитване.");
  const allowed = ["status", "draft", "draft_by", "category", "priority", "order_name", "store_id", "order_id", "return_id"];
  const sets = Object.keys(patch).filter((k) => allowed.includes(k));
  if (patch.status && !["open", "drafted", "waiting", "answered", "closed"].includes(patch.status)) throw new Error("Невалиден статус.");
  if (!sets.length) return t;
  db.prepare(`UPDATE tickets SET ${sets.map((k) => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`).run(...sets.map((k) => patch[k] ?? null), Date.now(), id);
  bus.emit("support.changed");
  return getTicket(id);
}

/** Order facts the reply may use. Nothing else about the customer leaves this machine. */
export function orderFacts(t) {
  const o = t.order_id ? allOrders().find((x) => x.id === t.order_id) : null;
  if (!o) return null;
  const tracking = o.tracking.length ? o.tracking : o.supplier?.trackNumber ? [{ number: o.supplier.trackNumber, company: o.supplier.logisticName, url: o.supplier.trackUrl }] : [];
  return { number: o.name, placed: o.createdAt.slice(0, 10), payment: o.financial, fulfillment: o.fulfillment, cancelled: o.cancelled, items: o.items.map((i) => `${i.quantity}× ${i.title}`), tracking, supplierStatus: o.supplier?.status ?? null };
}

/** Template reply for "where is my order" — only real data, no AI needed. */
export function trackingTemplate(t, facts) {
  const hi = t.name ? `Здравейте, ${t.name.split(" ")[0]},` : "Здравейте,";
  if (!facts) return `${hi}\n\nБлагодарим за съобщението! За да проверим пратката, моля, изпратете ни номера на поръчката (напр. #1001).\n\nПоздрави`;
  if (facts.cancelled) return `${hi}\n\nПоръчка ${facts.number} е отказана. Ако имате въпроси, отговорете на този имейл и ще помогнем.\n\nПоздрави`;
  if (facts.tracking.length) {
    const tr = facts.tracking[0];
    return `${hi}\n\nПоръчка ${facts.number} е изпратена${tr.company ? ` с ${tr.company}` : ""}. Номер за проследяване: ${tr.number}${tr.url ? `\n${tr.url}` : ""}\n\nПратката може да не се вижда онлайн 1–3 дни след изпращане. Ако имате въпроси, пишете ни.\n\nПоздрави`;
  }
  return `${hi}\n\nПоръчка ${facts.number} от ${facts.placed} се подготвя за изпращане. Ще получите имейл с номер за проследяване веднага щом пратката тръгне.\n\nПоздрави`;
}

// ── intake token (URL secret for the support webhook) ──
export function intakeToken() {
  let t = kvGet("support.intakeToken", null);
  if (!t) t = kvSet("support.intakeToken", crypto.randomBytes(18).toString("base64url"));
  return t;
}
export const rotateIntakeToken = () => kvSet("support.intakeToken", crypto.randomBytes(18).toString("base64url"));
export function checkIntakeToken(token) {
  const a = Buffer.from(String(token || "")), b = Buffer.from(intakeToken());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── triage pass (job) ──
/**
 * Open tickets → link order, draft a reply, open a return case for return/refund/damage requests.
 * draftAi(ticket, facts) is injected (AI module); it is used only when allowed and budgeted.
 */
export async function triage({ draftAi = null, openReturn = null, aiAllowed = false } = {}) {
  const out = { drafted: 0, returns: 0, ai: 0 };
  for (const t of listTickets({ status: "open", limit: 50 })) {
    const key = `triage:${t.id}`;
    if (!claimOnce(key).claimed) continue;
    try {
      let tt = t;
      if (!tt.order_id) {
        const o = findOrder(`${t.subject} ${t.message}`, t.order_name);
        if (o) tt = updateTicket(t.id, { order_name: o.name, store_id: o.storeId, order_id: o.id });
      }
      const facts = orderFacts(tt);
      if (["return", "refund", "damaged"].includes(tt.category) && facts && openReturn && !tt.return_id) {
        const r = openReturn(tt);
        if (r) {
          tt = updateTicket(tt.id, { return_id: r.id });
          out.returns++;
        }
      }
      let draft = null, by = "шаблон";
      if (tt.category === "tracking") draft = trackingTemplate(tt, facts);
      else if (aiAllowed && draftAi) {
        try {
          const d = await draftAi(tt, facts);
          draft = d.reply + (d.internalNote ? `\n\n— бележка за теб: ${d.internalNote}` : "");
          by = "AI";
          out.ai++;
        } catch (err) {
          draft = null;
          execLog("support", "draft", "failed", `AI чернова: ${err.message}`, tt.id);
        }
      }
      if (!draft && ["return", "refund", "damaged"].includes(tt.category)) {
        draft = `${tt.name ? `Здравейте, ${tt.name.split(" ")[0]},` : "Здравейте,"}\n\nСъжаляваме за неудобството! Получихме заявката ви${facts ? ` за поръчка ${facts.number}` : ""} и ще я прегледаме до 1 работен ден.${tt.category === "damaged" ? " Ще ви помолим да изпратите снимка на продукта и опаковката, за да решим случая по-бързо." : ""}\n\nПоздрави`;
      }
      if (draft) {
        updateTicket(tt.id, { draft, draft_by: by, status: ["return", "refund", "damaged", "cancel"].includes(tt.category) ? "waiting" : "drafted" });
        out.drafted++;
      }
      finishOnce(key, true, { drafted: Boolean(draft) });
    } catch (err) {
      finishOnce(key, false, { error: err.message });
    }
  }
  return out;
}

export function supportStats() {
  const now = Date.now();
  const rows = db.prepare("SELECT status, priority, due_at FROM tickets WHERE status NOT IN ('answered','closed')").all();
  return { open: rows.length, overdue: rows.filter((r) => r.due_at < now).length, high: rows.filter((r) => r.priority === "high").length };
}
