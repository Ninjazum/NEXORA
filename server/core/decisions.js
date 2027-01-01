// Decision Center: everything NEXORA needs from YOU that is more than an approve/reject — a question, a choice
// between options, a consultation, a request for information, an opportunity, a warning, a critical alert, a strategy
// proposal or a progress report. Each is linked to its mission / step / agent, persisted, delivered to the dashboard
// and Telegram/Discord, and the work that waits for it resumes as soon as you answer.
// (Permission requests for actions stay in Autopilot › Одобрения; the Decision Center shows both in one inbox.)
import crypto from "node:crypto";
import { z } from "zod";
import { db, uid, execLog } from "./db.js";
import { bus } from "../bus.js";
import { audit } from "../audit.js";

export const KINDS = {
  clarification: "Уточнение", choice: "Избор", consultation: "Мнение", info_request: "Нужна информация", opportunity: "Възможност",
  warning: "Предупреждение", alert: "Спешно", proposal: "Предложение", report: "Отчет", approval: "Разрешение",
};
const Create = z.object({
  kind: z.enum(Object.keys(KINDS)),
  title: z.string().min(3).max(200),
  body: z.string().max(4000).default(""),
  options: z.array(z.object({ id: z.string().regex(/^[\w-]{1,30}$/), label: z.string().min(1).max(120) })).max(8).default([]),
  allowText: z.boolean().default(false),
  missionId: z.string().nullable().default(null),
  stepId: z.string().nullable().default(null),
  agent: z.string().max(80).nullable().default(null),
  priority: z.enum(["low", "normal", "high", "critical"]).default("normal"),
  dueAt: z.number().nullable().default(null),
});

let notifier = null; // (title, text) => Promise — Telegram / Discord, injected by the Autopilot
export const setDecisionNotifier = (fn) => (notifier = fn);

const parse = (r) => r && { ...r, options: JSON.parse(r.options), answer: r.answer ? JSON.parse(r.answer) : null, notes: JSON.parse(r.notes || "[]"), allowText: Boolean(r.allow_text) };
export const getDecision = (id) => parse(db.prepare("SELECT * FROM decisions WHERE id = ? OR code = ?").get(id, String(id).toUpperCase()));
export function listDecisions({ status = null, missionId = null, limit = 100 } = {}) {
  const where = [], args = [];
  if (status) where.push(`status IN (${status.split(",").map(() => "?").join(",")})`), args.push(...status.split(","));
  if (missionId) where.push("mission_id = ?"), args.push(missionId);
  return db.prepare(`SELECT * FROM decisions ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY CASE priority WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, created_at DESC LIMIT ?`).all(...args, limit).map(parse);
}
/** Decisions that wait for you right now (postponed ones come back when their time is up). */
export const openDecisions = () => listDecisions({ status: "open" }).concat(listDecisions({ status: "postponed" }).filter((d) => d.postponed_until <= Date.now()));

export function createDecision(raw, { notify = true } = {}) {
  const d = Create.parse(raw);
  // the same open question for the same mission step is asked once
  if (d.missionId && d.stepId) {
    const dup = db.prepare("SELECT id FROM decisions WHERE mission_id = ? AND step_id = ? AND status IN ('open','postponed')").get(d.missionId, d.stepId);
    if (dup) return getDecision(dup.id);
  }
  const id = uid(10);
  const code = crypto.randomBytes(3).toString("hex").toUpperCase(); // short code for answering from Telegram
  db.prepare("INSERT INTO decisions (id, code, kind, title, body, options, allow_text, mission_id, step_id, agent, priority, status, created_at, updated_at, due_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,'open',?,?,?)").run(
    id, code, d.kind, d.title, d.body, JSON.stringify(d.options), d.allowText ? 1 : 0, d.missionId, d.stepId, d.agent, d.priority, Date.now(), Date.now(), d.dueAt,
  );
  execLog("core", "decision", "approval", `${KINDS[d.kind]}: ${d.title}`, id);
  bus.emit("decisions.changed");
  if (notify && notifier) {
    const opts = d.options.map((o, i) => `${i + 1}. ${o.label}`).join("\n");
    const how = d.options.length || d.allowText ? `\n\nОтговори в NEXORA › Решения или тук: /reshi ${code} ${d.options.length ? "<номер>" : "<текст>"}` : "";
    notifier(`${d.priority === "critical" ? "🚨" : "❓"} ${KINDS[d.kind]}: ${d.title}`, `${d.body ? `${d.body.slice(0, 900)}\n\n` : ""}${opts}${how}`).catch?.(() => {});
  }
  return getDecision(id);
}

/** Your answer: one of the options and/or free text. The waiting mission step resumes. */
export function answerDecision(id, { option = null, text = "", by = "ти" } = {}) {
  const d = getDecision(id);
  if (!d) throw new Error("Няма такова решение.");
  if (!["open", "postponed"].includes(d.status)) throw new Error("Това решение вече е затворено.");
  let opt = null;
  if (option != null && option !== "") {
    opt = d.options.find((o) => o.id === String(option)) || d.options[Number(option) - 1];
    if (!opt) throw new Error("Няма такъв вариант.");
  }
  const t = String(text || "").trim().slice(0, 2000);
  if (!opt && !t) throw new Error(d.options.length ? "Избери вариант." : "Напиши отговор.");
  if (!opt && t && !d.allowText && d.options.length) throw new Error("Тук се избира от вариантите.");
  const answer = { option: opt?.id ?? null, label: opt?.label ?? null, text: t, by, at: Date.now() };
  db.prepare("UPDATE decisions SET status = 'answered', answer = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(answer), Date.now(), d.id);
  audit("info", "decisions", `Решение „${d.title}“: ${opt?.label ?? t.slice(0, 80)} (${by})`);
  bus.emit("decisions.changed");
  bus.emit("decision.answered", { id: d.id, missionId: d.mission_id, stepId: d.step_id, answer });
  return getDecision(d.id);
}

export function postponeDecision(id, hours = 24, by = "ти") {
  const d = getDecision(id);
  if (!d || !["open", "postponed"].includes(d.status)) throw new Error("Няма такова отворено решение.");
  const until = Date.now() + Math.max(0.25, Math.min(24 * 30, Number(hours) || 24)) * 3600e3;
  db.prepare("UPDATE decisions SET status = 'postponed', postponed_until = ?, updated_at = ? WHERE id = ?").run(until, Date.now(), d.id);
  addNote(d.id, `отложено от ${by} до ${new Date(until).toLocaleString("bg-BG")}`);
  bus.emit("decisions.changed");
  return getDecision(d.id);
}

export function dismissDecision(id, by = "ти") {
  const d = getDecision(id);
  if (!d || !["open", "postponed"].includes(d.status)) throw new Error("Няма такова отворено решение.");
  db.prepare("UPDATE decisions SET status = 'dismissed', updated_at = ? WHERE id = ?").run(Date.now(), d.id);
  bus.emit("decisions.changed");
  bus.emit("decision.answered", { id: d.id, missionId: d.mission_id, stepId: d.step_id, answer: { dismissed: true, by, at: Date.now() } });
  return getDecision(d.id);
}

/** "Tell me more": the question stays open; the owner of the question (mission / agent) can add details. */
export function requestMoreInfo(id, question = "", by = "ти") {
  const d = getDecision(id);
  if (!d || !["open", "postponed"].includes(d.status)) throw new Error("Няма такова отворено решение.");
  addNote(d.id, `${by} иска повече информация${question ? `: ${String(question).slice(0, 500)}` : ""}`);
  bus.emit("decision.moreinfo", { id: d.id, question });
  bus.emit("decisions.changed");
  return getDecision(d.id);
}
export function addNote(id, text) {
  const d = getDecision(id);
  if (!d) return;
  db.prepare("UPDATE decisions SET notes = ?, updated_at = ? WHERE id = ?").run(JSON.stringify([...d.notes, { at: Date.now(), text: String(text).slice(0, 2000) }].slice(-20)), Date.now(), d.id);
}

/** Telegram: "/reshi ABC123 2" or "/reshi ABC123 текст". */
export function answerFromText(line, by = "Telegram") {
  const m = String(line).match(/^\/(?:reshi|решение|decide)\s+([0-9a-f]{6})\s+([\s\S]+)$/i);
  if (!m) return null;
  const d = getDecision(m[1]);
  if (!d) throw new Error("Няма решение с този код.");
  const rest = m[2].trim();
  return /^\d$/.test(rest) && d.options.length ? answerDecision(d.id, { option: Number(rest), by }) : answerDecision(d.id, { text: rest, by });
}
