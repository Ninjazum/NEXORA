// Security audit trail: failed auth attempts, blocked tunnel requests, credential changes.
import { jsonFile } from "./jsonfile.js";
import { bus } from "./bus.js";

const db = jsonFile("audit.json", { events: [] });

/** level: info | warn | alert */
export function audit(level, kind, message, meta = {}) {
  const ev = { ts: Date.now(), level, kind, message: String(message).slice(0, 300), ...meta };
  db.get().events.push(ev);
  if (db.get().events.length > 1000) db.get().events.splice(0, db.get().events.length - 1000);
  db.save();
  bus.emit("audit", ev);
  return ev;
}

export const auditEvents = (limit = 200) => db.get().events.slice(-limit).reverse();

export function auditSummary(hours = 24) {
  const since = Date.now() - hours * 3600_000;
  const recent = db.get().events.filter((e) => e.ts >= since);
  return { total: recent.length, alerts: recent.filter((e) => e.level === "alert").length, warns: recent.filter((e) => e.level === "warn").length };
}
