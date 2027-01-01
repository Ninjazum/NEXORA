// AI receipts — for every AI answer: WHICH provider and EXACT model answered (as the provider reported it), how many
// calls and tokens, what it cost (paid providers only, estimated from list prices), in which privacy mode, whether
// customer data was involved, and which providers were tried and failed first. Deterministic commands that need no
// model get a receipt too (provider "none"), so "which model answered?" always has a true answer.
//
// The provider code reports each model call with noteModelUse(); the AI Gateway route opens a receipt per request
// (AsyncLocalStorage), so parallel requests never mix their models or tokens.
import { AsyncLocalStorage } from "node:async_hooks";
import { db, uid } from "./core/db.js";
import { bus } from "./bus.js";

// table: ai_receipts (migration in core/db.js)

const als = new AsyncLocalStorage();
const fresh = (kind, label, privacy, pii) => ({ kind, label, privacy, pii, started: Date.now(), models: [], calls: 0, tokensIn: 0, tokensOut: 0, usd: 0, tried: [] });

/** Run fn with an open receipt; returns fn's result. The receipt is written when fn settles. */
export async function withReceipt({ kind = "text", label = "", privacy = "?", pii = false }, fn) {
  const r = fresh(kind, label, privacy, pii);
  try {
    const out = await als.run(r, fn);
    write(r, true);
    return out;
  } catch (err) {
    write(r, false, err?.message);
    throw err;
  }
}
/** Called by the provider code for each model call (inside a receipt). */
export function noteModelUse({ provider, model, tokensIn = 0, tokensOut = 0, usd = 0 }) {
  const r = als.getStore();
  if (!r) return;
  r.provider = provider;
  if (model && !r.models.includes(model)) r.models.push(model);
  r.calls++;
  r.tokensIn += tokensIn;
  r.tokensOut += tokensOut;
  r.usd += usd;
}
/** The route reports a provider it tried that failed (quota, outage) before the one that answered. */
export function noteTried(provider, why) {
  const r = als.getStore();
  if (r) r.tried.push({ provider, why: String(why || "").slice(0, 160) });
}
export const currentReceipt = () => als.getStore() || null;

let last = null;
function write(r, ok, error = null) {
  const row = {
    id: uid(10), at: Date.now(), kind: r.kind, label: String(r.label || "").slice(0, 80), provider: r.provider || (ok ? "none" : "—"), models: r.models, calls: r.calls,
    tokens_in: r.tokensIn, tokens_out: r.tokensOut, usd: +r.usd.toFixed(6), privacy: r.privacy, pii: r.pii ? 1 : 0, ms: Date.now() - r.started, ok: ok ? 1 : 0, error: error ? String(error).slice(0, 300) : null, tried: r.tried, cached: 0,
  };
  // a failed request that never reached a model is still recorded (so failures are visible), but kept short
  db.prepare("INSERT INTO ai_receipts (id, at, kind, label, provider, models, calls, tokens_in, tokens_out, usd, privacy, pii, ms, ok, error, tried, cached) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
    row.id, row.at, row.kind, row.label, row.provider, JSON.stringify(row.models), row.calls, row.tokens_in, row.tokens_out, row.usd, row.privacy, row.pii, row.ms, row.ok, row.error, JSON.stringify(row.tried), 0,
  );
  if (ok && row.provider !== "none") last = row;
  pruneSoon();
  bus.emit("ai.receipt", row);
  return row;
}
/** A deterministic command answered without any model (still a receipt: provider "none"). */
export function commandReceipt(label, privacy) {
  return write({ ...fresh("command", label, privacy, false), provider: "none" }, true);
}
const parse = (x) => x && { ...x, models: JSON.parse(x.models), tried: JSON.parse(x.tried), ok: Boolean(x.ok), pii: Boolean(x.pii) };
export const listReceipts = (limit = 50) => db.prepare("SELECT * FROM ai_receipts ORDER BY at DESC LIMIT ?").all(Math.min(500, limit)).map(parse);
/** The last request a model actually answered (from memory, else from the table). */
export const lastReceipt = () => last || parse(db.prepare("SELECT * FROM ai_receipts WHERE ok = 1 AND provider != 'none' ORDER BY at DESC LIMIT 1").get()) || null;
export function receiptTotals(sinceMs = Date.now() - 86400e3) {
  return db.prepare("SELECT provider, COUNT(*) n, SUM(calls) calls, SUM(tokens_in) tin, SUM(tokens_out) tout, SUM(usd) usd, SUM(1 - ok) failed FROM ai_receipts WHERE at >= ? GROUP BY provider").all(sinceMs);
}
let pruneT = null;
function pruneSoon() {
  if (pruneT) return;
  pruneT = setTimeout(() => {
    pruneT = null;
    db.prepare("DELETE FROM ai_receipts WHERE at < ?").run(Date.now() - 90 * 86400e3); // receipts are kept 90 days
  }, 60e3);
  pruneT.unref?.();
}
