// NEXORA Autopilot — the policy engine every automatic action goes through.
//
//  mode (per engine, capped by the global mode):  manual < assisted < autonomous
//    manual      nothing runs on its own; only your clicks
//    assisted    analysis runs on its own; anything with an external effect waits in the Approval Center
//    autonomous  actions inside the limits run on their own; anything outside the limits waits for approval
//
//  Hard rules no mode can change: budgets, the emergency stop, live trading stays blocked,
//  AI can never raise a limit, and every action is idempotent.
import { db, tx, uid, kvGet, kvSet, claimOnce, finishOnce, releaseOnce, markOnce, execLog, recentExecLog, BOOT_AT, unknownOutcomes } from "./db.js";
import { enqueue, registerJob, cancelAllQueued, setQueuePauseCheck } from "./queue.js";
import { bus, log } from "../bus.js";
import { audit } from "../audit.js";

export const MODES = ["manual", "assisted", "autonomous"];
const rank = (m) => MODES.indexOf(m);

export const ENGINES = {
  trading: { name: "Trading Engine", desc: "Изпълнение на сигнали (TradingView, стратегии) в paper или MT5 демо. Реалните акаунти остават блокирани." },
  commerce: { name: "Commerce Engine", desc: "Подготовка на продукти, AI текстове, Shopify чернови." },
  fulfillment: { name: "Fulfillment Engine", desc: "Платени поръчки → неплатена CJ поръчка, в рамките на бюджета и минималния марж." },
  marketing: { name: "Marketing Engine", desc: "Meta и TikTok реклами: синхрон, твърд лимит на разхода, спиране на губещи реклами, A/B тестове. Увеличение на бюджет и пускане винаги искат одобрение." },
  intelligence: { name: "Intelligence Engine", desc: "Конкуренти, трендове, Product Hunter, пазарно разузнаване по график." },
  support: { name: "Support & Returns Engine", desc: "Класифицира запитвания, подготвя отговори, връщания. Възстановяване на пари — само по политиката и бюджета." },
};

export const BUDGETS = {
  ai_usd: { label: "AI разходи", currency: "USD" },
  supplier_orders: { label: "Поръчки към доставчици", currency: "USD" },
  ad_spend: { label: "Реклама", currency: "EUR" },
  refunds: { label: "Възстановени суми", currency: "EUR" },
};

const DEFAULTS = {
  globalMode: "assisted",
  engines: {
    trading: { enabled: true, mode: "autonomous" }, // paper / MT5 demo only — the risk engine still decides every trade
    commerce: { enabled: true, mode: "assisted" },
    fulfillment: { enabled: false, mode: "assisted" },
    marketing: { enabled: false, mode: "manual" },
    intelligence: { enabled: true, mode: "assisted" },
    support: { enabled: true, mode: "assisted" },
  },
  budgets: {
    ai_usd: { daily: 3, monthly: 40 },
    supplier_orders: { daily: 150, monthly: 1500 },
    ad_spend: { daily: 0, monthly: 0 },
    refunds: { daily: 150, monthly: 1000 },
  },
  limits: {
    fulfillment: { minMarginPct: 15, maxOrderCost: 60, minOrderAgeMin: 10 },
    approvals: { defaultTtlHours: 24, signalTtlMin: 3 },
    pricing: { maxChangePct: 15, minMarginPct: 15 }, // automatic price changes above this need approval
    support: { autoRefundMax: 0, refundWindowDays: 30 }, // 0 = every refund needs your approval
    marketing: {
      killSpendMultiple: 1.5, // pause an ad that spent this × break-even CPA without a purchase
      minRoasFactor: 0.8, // pause when ROAS (3 days) < break-even ROAS × this, after 2× break-even CPA spend
      scaleRoasFactor: 1.3, // suggest +budget when ROAS ≥ break-even × this and ≥ 3 purchases
      scaleStepPct: 20, // size of a suggested budget increase
      maxDailyBudgetPerCampaign: 50, // hard cap for any one campaign / ad set
      warnAtPct: 80, // alert when today's spend reaches this % of the daily cap
      defaultBreakEvenRoas: 2, // for campaigns not linked to a product
      minImpressionsAB: 1000, // per variant before an A/B test can be decided
      reportingLagMin: 60, // how late platforms report spend; counted as a reserve by the Spend Guard
      safetyMarginPct: 10, // stop this % before the cap
      platformOverspendPct: 25, // a platform may spend more than the daily budget on one day
      noCapAction: "warn", // active campaigns but no NEXORA cap: "warn" or "pause"
    },
  },
  emergency: { active: false, at: null, reason: null },
};

export function getPolicy() {
  const p = kvGet("autopilot", null);
  if (!p) return kvSet("autopilot", structuredClone(DEFAULTS));
  // forward-compatible merge with new defaults
  const merged = { ...structuredClone(DEFAULTS), ...p, engines: { ...DEFAULTS.engines, ...p.engines }, budgets: { ...DEFAULTS.budgets, ...p.budgets }, limits: { ...DEFAULTS.limits, ...p.limits } };
  for (const k of Object.keys(DEFAULTS.limits)) merged.limits[k] = { ...DEFAULTS.limits[k], ...(p.limits?.[k] || {}) };
  return merged;
}
const savePolicy = (p) => {
  kvSet("autopilot", p);
  bus.emit("autopilot.changed");
  return p;
};

/** The mode an engine actually runs in: disabled or emergency → manual; never above the global mode. */
export function effectiveMode(engine) {
  const p = getPolicy();
  if (p.emergency.active) return "manual";
  const e = p.engines[engine];
  if (!e) return "assisted"; // core actions (analysis) are never fully autonomous by default
  if (!e.enabled) return "manual";
  return rank(e.mode) <= rank(p.globalMode) ? e.mode : p.globalMode;
}

export function updatePolicy(patch, by = "ти") {
  const p = getPolicy();
  if (patch.globalMode && MODES.includes(patch.globalMode)) p.globalMode = patch.globalMode;
  for (const [k, v] of Object.entries(patch.engines || {})) {
    if (!p.engines[k]) continue;
    if (v.enabled !== undefined) p.engines[k].enabled = Boolean(v.enabled);
    if (v.mode && MODES.includes(v.mode)) p.engines[k].mode = v.mode;
  }
  for (const [k, v] of Object.entries(patch.budgets || {})) {
    if (!p.budgets[k]) continue;
    for (const f of ["daily", "monthly"]) if (v[f] !== undefined) p.budgets[k][f] = Math.max(0, Math.min(1e6, Number(v[f]) || 0));
  }
  if (patch.limits?.fulfillment) {
    const f = patch.limits.fulfillment;
    const L = p.limits.fulfillment;
    if (f.minMarginPct !== undefined) L.minMarginPct = Math.max(0, Math.min(90, Number(f.minMarginPct)));
    if (f.maxOrderCost !== undefined) L.maxOrderCost = Math.max(0, Math.min(10000, Number(f.maxOrderCost)));
    if (f.minOrderAgeMin !== undefined) L.minOrderAgeMin = Math.max(0, Math.min(1440, Number(f.minOrderAgeMin)));
  }
  const clampSet = (group, key, lo, hi) => {
    const v = patch.limits?.[group]?.[key];
    if (v !== undefined && Number.isFinite(Number(v))) p.limits[group][key] = Math.max(lo, Math.min(hi, Number(v)));
  };
  clampSet("pricing", "maxChangePct", 0, 100);
  clampSet("pricing", "minMarginPct", 0, 90);
  clampSet("support", "autoRefundMax", 0, 10000);
  clampSet("support", "refundWindowDays", 0, 365);
  clampSet("marketing", "killSpendMultiple", 0.5, 10);
  clampSet("marketing", "minRoasFactor", 0, 2);
  clampSet("marketing", "scaleRoasFactor", 1, 5);
  clampSet("marketing", "scaleStepPct", 1, 50);
  clampSet("marketing", "maxDailyBudgetPerCampaign", 0, 100000);
  clampSet("marketing", "warnAtPct", 10, 100);
  clampSet("marketing", "defaultBreakEvenRoas", 0.5, 20);
  clampSet("marketing", "minImpressionsAB", 100, 1000000);
  clampSet("marketing", "reportingLagMin", 0, 1440);
  clampSet("marketing", "safetyMarginPct", 0, 50);
  clampSet("marketing", "platformOverspendPct", 0, 100);
  if (["warn", "pause"].includes(patch.limits?.marketing?.noCapAction)) p.limits.marketing.noCapAction = patch.limits.marketing.noCapAction;
  savePolicy(p);
  execLog("core", "policy", "ok", `Настройките на Autopilot са променени от ${by}`);
  audit("info", "autopilot", `Autopilot настройки променени (${by})`);
  return p;
}

// ── budgets (ledger in SQLite; reservations are transactional) ──

const period = (d = new Date()) => ({ day: d.toLocaleDateString("sv-SE"), month: d.toLocaleDateString("sv-SE").slice(0, 7) });

export function budgetUsage(category) {
  const { day, month } = period();
  const q = "SELECT COALESCE(SUM(amount),0) s FROM ledger WHERE category = ? AND status IN ('reserved','committed') AND ";
  return { day: db.prepare(q + "day = ?").get(category, day).s, month: db.prepare(q + "month = ?").get(category, month).s };
}

/** Reserve money against the daily and monthly caps. Throws with a clear reason when the cap would be exceeded. */
export function reserveBudget(category, amount, ref, note = "") {
  const lim = getPolicy().budgets[category];
  if (!lim) throw new Error(`Непозната бюджетна категория ${category}`);
  return tx(() => {
    const u = budgetUsage(category);
    if (u.day + amount > lim.daily + 1e-9) throw Object.assign(new Error(`Дневният бюджет „${BUDGETS[category].label}“ би бил надвишен (${(u.day + amount).toFixed(2)} > ${lim.daily})`), { budget: true });
    if (u.month + amount > lim.monthly + 1e-9) throw Object.assign(new Error(`Месечният бюджет „${BUDGETS[category].label}“ би бил надвишен (${(u.month + amount).toFixed(2)} > ${lim.monthly})`), { budget: true });
    const id = uid();
    const { day, month } = period();
    db.prepare("INSERT INTO ledger (id, category, amount, currency, status, ref, note, day, month, created_at) VALUES (?,?,?,?, 'reserved', ?,?,?,?,?)").run(id, category, amount, BUDGETS[category].currency, ref, note, day, month, Date.now());
    return id;
  });
}
export const commitBudget = (id, amount) => db.prepare("UPDATE ledger SET status = 'committed', amount = COALESCE(?, amount) WHERE id = ?").run(amount ?? null, id);
export const releaseBudget = (id) => db.prepare("UPDATE ledger SET status = 'released' WHERE id = ? AND status = 'reserved'").run(id);

/** Set the actual spend for one ref and day (e.g. "ads:meta:2026-11-28"), replacing the previous value. */
export function setActualSpend(category, ref, amount, date) {
  const day = date, month = date.slice(0, 7);
  tx(() => {
    db.prepare("DELETE FROM ledger WHERE category = ? AND ref = ? AND status = 'committed'").run(category, ref);
    if (amount > 0) db.prepare("INSERT INTO ledger (id, category, amount, currency, status, ref, note, day, month, created_at) VALUES (?,?,?,?, 'committed', ?,?,?,?,?)").run(uid(), category, amount, BUDGETS[category].currency, ref, "реален разход от платформата", day, month, Date.now());
  });
}

/** Record money that was already spent (e.g. AI tokens). */
export function recordSpend(category, amount, ref, note = "") {
  if (!(amount > 0)) return;
  const { day, month } = period();
  db.prepare("INSERT INTO ledger (id, category, amount, currency, status, ref, note, day, month, created_at) VALUES (?,?,?,?, 'committed', ?,?,?,?,?)").run(uid(), category, amount, BUDGETS[category].currency, ref, note, day, month, Date.now());
}
export function budgetLeft(category) {
  const lim = getPolicy().budgets[category];
  const u = budgetUsage(category);
  return Math.min(lim.daily - u.day, lim.monthly - u.month);
}

// ── actions ──────────────────────────────────────────────────

const ACTIONS = new Map();
/**
 * def: { engine, title(payload), external, prepare?(payload) → { amount?, currency?, details?, needsApproval?: reason },
 *        run(payload, ctx) → result, ttlMs? }
 */
export function registerAction(id, def) {
  ACTIONS.set(id, def);
}
export const actionDef = (id) => ACTIONS.get(id);

function notifyApproval(a) {
  bus.emit("approval.new", a);
}

function createApproval(actionId, def, payload, { requestedBy, idemKey, reason, prep }) {
  const p = getPolicy();
  const ttl = def.ttlMs ?? p.limits.approvals.defaultTtlHours * 3600_000;
  const id = uid(10);
  // Nobody answered in time: the same action may be proposed again. (A rejected one stays rejected.)
  if (idemKey) db.prepare("UPDATE approvals SET status = 'expired', decided_at = COALESCE(decided_at, ?), idem_key = idem_key || '#' || id WHERE idem_key = ? AND (status = 'expired' OR (status = 'pending' AND expires_at < ?))").run(Date.now(), `appr:${idemKey}`, Date.now());
  const r = db
    .prepare("INSERT OR IGNORE INTO approvals (id, action, engine, title, details, payload, status, requested_by, idem_key, amount, currency, created_at, expires_at) VALUES (?,?,?,?,?,?, 'pending', ?,?,?,?,?,?)")
    .run(id, actionId, def.engine, def.title(payload), JSON.stringify({ reason, ...(prep?.details || {}) }), JSON.stringify(payload), requestedBy, idemKey ? `appr:${idemKey}` : null, prep?.amount ?? null, prep?.currency ?? null, Date.now(), Date.now() + ttl);
  if (r.changes === 0) return { status: "awaiting_approval", duplicate: true, approvalId: db.prepare("SELECT id FROM approvals WHERE idem_key = ?").get(`appr:${idemKey}`)?.id };
  const a = getApproval(id);
  execLog(def.engine, actionId, "approval", `Чака одобрение: ${a.title} — ${reason}`, id);
  notifyApproval(a);
  bus.emit("approvals.changed");
  return { status: "awaiting_approval", approvalId: id };
}

/**
 * An action that was still "pending" when NEXORA stopped (crash, power loss, restart) may have been carried out
 * by the outside system just before. Never blindly repeat it:
 *   def.reconcile(payload) → { done: true, result }   it happened → record it, do not repeat
 *                          → { done: false }          it did not happen → safe to run again
 *                          → null / throws            cannot tell
 *   cannot tell + def.retrySafe (setting an absolute value: a price, a status) → run again
 *   cannot tell + money/creation (supplier order, refund, campaign, trade) → "unknown": a task for you, no retry
 */
async function recoverInterrupted(actionId, def, payload, key) {
  let verdict = null;
  if (def.reconcile) {
    try {
      verdict = await def.reconcile(payload);
    } catch (err) {
      verdict = null;
      execLog(def.engine, actionId, "reconcile", `Сверка след срив неуспешна: ${err.message}`);
    }
  }
  if (verdict?.done) {
    finishOnce(key, true, verdict.result ?? { reconciled: true });
    execLog(def.engine, actionId, "reconciled", `${def.title(payload)} — изпълнено преди срива (потвърдено от външната система), не се повтаря`);
    return { done: true, result: verdict.result ?? { reconciled: true } };
  }
  if (verdict?.done === false || (verdict == null && def.retrySafe)) {
    releaseOnce(key);
    if (!claimOnce(key).claimed) throw new Error("Същото действие вече се изпълнява.");
    execLog(def.engine, actionId, "recovered", `${def.title(payload)} — прекъснато от срив, ${verdict ? "не е изпълнено" : "безопасно за повторение"} → изпълнява се отново`);
    return { done: false };
  }
  markOnce(key, "unknown", { actionId, title: def.title(payload), payload, at: Date.now() });
  execLog(def.engine, actionId, "unknown", `${def.title(payload)} — прекъснато от срив, изходът е неизвестен. НЕ се повтаря автоматично — провери ръчно.`);
  audit("warn", "autopilot", `Неизвестен изход след срив: ${def.title(payload)}`);
  bus.emit("action.unknown", { actionId, title: def.title(payload) });
  throw Object.assign(new Error(`Неизвестен изход след срив: „${def.title(payload)}“. Провери ръчно (Autopilot › Одобрения) — няма да се повтори само.`), { permanent: true });
}

async function execute(actionId, def, payload, { idemKey, by }) {
  const key = idemKey ? `act:${actionId}:${idemKey}` : null;
  if (key) {
    const c = claimOnce(key);
    if (!c.claimed) {
      if (c.status === "done") return { status: "duplicate", result: c.result };
      if (c.status === "unknown") throw Object.assign(new Error(`Изходът на „${def.title(payload)}“ след срив е неизвестен — реши го ръчно в Autopilot › Одобрения.`), { permanent: true });
      if (c.status === "pending") {
        if (c.since >= BOOT_AT) throw new Error("Същото действие вече се изпълнява.");
        const rec = await recoverInterrupted(actionId, def, payload, key);
        if (rec.done) return { status: "executed", result: rec.result, reconciled: true };
      } else {
        releaseOnce(key); // a failed attempt may be retried
        if (!claimOnce(key).claimed) throw new Error("Същото действие вече се изпълнява.");
      }
    }
  }
  let reservation = null;
  try {
    const prep = def.prepare ? await def.prepare(payload) : {};
    if (prep.block) throw Object.assign(new Error(prep.block), { permanent: true });
    if (prep.amount > 0 && prep.budget) reservation = reserveBudget(prep.budget, prep.amount, `${actionId}:${idemKey ?? ""}`, def.title(payload));
    const result = await def.run(payload, { by });
    if (reservation) commitBudget(reservation, result?.actualAmount);
    if (key) finishOnce(key, true, result);
    execLog(def.engine, actionId, "done", `${def.title(payload)} — изпълнено (${by})`, idemKey);
    bus.emit("autopilot.action", { actionId, ok: true });
    return { status: "executed", result };
  } catch (err) {
    if (reservation) releaseBudget(reservation);
    if (key) finishOnce(key, false, { error: err.message });
    execLog(def.engine, actionId, "failed", `${def.title(payload)}: ${err.message}`, idemKey);
    throw err;
  }
}

/**
 * The single entry point for anything with an effect.
 *   trigger "user"  → you clicked it: runs now (budgets and idempotency still apply)
 *   trigger "auto"  → an engine/agent wants it: decided by the engine's mode and limits
 * Returns { status: executed | awaiting_approval | skipped | blocked | duplicate, ... }
 */
export async function requestAction(actionId, payload, { trigger = "auto", requestedBy = "autopilot", idemKey = null } = {}) {
  const def = ACTIONS.get(actionId);
  if (!def) throw new Error(`Непознато действие ${actionId}`);
  const p = getPolicy();
  if (p.emergency.active && trigger !== "user") {
    execLog(def.engine, actionId, "blocked", `${def.title(payload)} — блокирано от Emergency Stop`);
    return { status: "blocked", reason: "Emergency Stop е активен" };
  }
  if (trigger === "user") return execute(actionId, def, payload, { idemKey, by: requestedBy });

  const mode = effectiveMode(def.engine);
  if (mode === "manual") {
    execLog(def.engine, actionId, "skipped", `${def.title(payload)} — ${ENGINES[def.engine]?.name ?? def.engine} е в ръчен режим`);
    return { status: "skipped", reason: "ръчен режим" };
  }
  if (!def.external) return execute(actionId, def, payload, { idemKey, by: requestedBy });

  let prep = {};
  try {
    prep = def.prepare ? await def.prepare(payload) : {};
  } catch (err) {
    execLog(def.engine, actionId, "blocked", `${def.title(payload)}: ${err.message}`);
    return { status: "blocked", reason: err.message };
  }
  if (prep.block) {
    execLog(def.engine, actionId, "blocked", `${def.title(payload)}: ${prep.block}`);
    return { status: "blocked", reason: prep.block };
  }
  // Protective actions (e.g. pausing ads at the hard spending limit) stop losses → they run in ASSISTED too.
  if (mode === "assisted" && !(def.protective?.(payload) && !prep.needsApproval)) return createApproval(actionId, def, payload, { requestedBy, idemKey, reason: "Assisted режим — нужно е твое одобрение", prep });
  // autonomous: within limits → run; outside → approval
  if (prep.needsApproval) return createApproval(actionId, def, payload, { requestedBy, idemKey, reason: prep.needsApproval, prep });
  if (prep.amount > 0 && prep.budget && budgetLeft(prep.budget) < prep.amount) return createApproval(actionId, def, payload, { requestedBy, idemKey, reason: "надвишава оставащия бюджет", prep });
  return execute(actionId, def, payload, { idemKey, by: `${requestedBy} (autonomous)` });
}

/** Actions whose outcome could not be verified after a crash — and how you resolve them. */
export const listUnknownOutcomes = () => unknownOutcomes().map((u) => ({ key: u.key, title: u.result?.title, actionId: u.result?.actionId, at: u.updated_at }));
export function resolveUnknownOutcome(key, outcome, by = "ти") {
  const row = unknownOutcomes().find((u) => u.key === key);
  if (!row) throw new Error("Няма такова действие с неизвестен изход.");
  if (outcome === "done") finishOnce(key, true, { resolvedBy: by, manual: true });
  else if (outcome === "retry") releaseOnce(key);
  else throw new Error("Избери „изпълнено“ или „повтори“.");
  execLog("core", row.result?.actionId || "action", "resolved", `${row.result?.title}: ${outcome === "done" ? "отбелязано като изпълнено" : "разрешено повторение"} (${by})`);
  audit("info", "autopilot", `Неизвестен изход разрешен (${outcome}): ${row.result?.title}`);
  bus.emit("approvals.changed");
  return { ok: true };
}

// ── approvals ────────────────────────────────────────────────

const parseA = (r) => r && { ...r, details: r.details ? JSON.parse(r.details) : {}, payload: JSON.parse(r.payload), result: r.result ? JSON.parse(r.result) : null };
export const getApproval = (id) => parseA(db.prepare("SELECT * FROM approvals WHERE id = ?").get(id));
export const listApprovals = (status = null, limit = 100) =>
  (status ? db.prepare("SELECT * FROM approvals WHERE status = ? ORDER BY created_at DESC LIMIT ?").all(status, limit) : db.prepare("SELECT * FROM approvals ORDER BY created_at DESC LIMIT ?").all(limit)).map(parseA);

export function expireApprovals() {
  const r = db.prepare("UPDATE approvals SET status = 'expired', decided_at = ? WHERE status = 'pending' AND expires_at < ?").run(Date.now(), Date.now());
  if (r.changes) bus.emit("approvals.changed");
}

/** Approve → the action runs through the job queue (survives restarts, idempotent). */
export function decideApproval(id, approve, by = "ти") {
  if (approve && getPolicy().emergency.active) throw new Error("Emergency Stop е активен — първо възобнови Autopilot.");
  const ok = tx(() => db.prepare("UPDATE approvals SET status = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status = 'pending' AND expires_at >= ?").run(approve ? "approved" : "rejected", Date.now(), by, id, Date.now()).changes === 1);
  if (!ok) throw new Error("Заявката вече е решена или е изтекла.");
  const a = getApproval(id);
  execLog(a.engine, a.action, approve ? "approved" : "rejected", `${a.title} — ${approve ? "одобрено" : "отказано"} от ${by}`, id);
  if (approve) enqueue("approval.execute", { approvalId: id }, { idemKey: `approval:${id}`, source: `одобрено от ${by}`, maxAttempts: 1 });
  bus.emit("approvals.changed");
  return a;
}

registerJob(
  "approval.execute",
  async ({ approvalId }) => {
    const a = getApproval(approvalId);
    if (!a || a.status !== "approved") return { skipped: true };
    const def = ACTIONS.get(a.action);
    try {
      const r = await execute(a.action, def, a.payload, { idemKey: a.idem_key?.replace(/^appr:/, "") || approvalId, by: `одобрено от ${a.decided_by}` });
      db.prepare("UPDATE approvals SET status = 'executed', result = ? WHERE id = ?").run(JSON.stringify(r.result ?? r), approvalId);
      return r;
    } catch (err) {
      db.prepare("UPDATE approvals SET status = 'failed', result = ? WHERE id = ?").run(JSON.stringify({ error: err.message }), approvalId);
      throw Object.assign(err, { permanent: true });
    } finally {
      bus.emit("approvals.changed");
    }
  },
  { engine: "core", concurrency: 2 },
);

// ── emergency stop ───────────────────────────────────────────

let onEmergency = []; // hooks: trading halt, MT5 close-all …
export const onEmergencyStop = (fn) => onEmergency.push(fn);

export async function emergencyStop(reason = "ръчно", { closePositions = false, by = "ти" } = {}) {
  const p = getPolicy();
  p.emergency = { active: true, at: Date.now(), reason, by };
  savePolicy(p);
  const cancelled = cancelAllQueued("Emergency Stop");
  const results = [];
  for (const fn of onEmergency) results.push(await Promise.resolve(fn({ closePositions })).catch((e) => `грешка: ${e.message}`));
  execLog("core", "emergency", "stop", `EMERGENCY STOP (${by}): ${reason} · отменени ${cancelled} задачи${closePositions ? " · затваряне на позиции" : ""}`);
  audit("alert", "emergency", `EMERGENCY STOP от ${by}: ${reason}`);
  log("error", "autopilot", `EMERGENCY STOP — ${reason}`);
  bus.emit("emergency", { active: true, reason, results });
  return { cancelled, results: results.filter(Boolean) };
}

export function resumeAutopilot(by = "ти") {
  const p = getPolicy();
  p.emergency = { active: false, at: Date.now(), reason: null, resumedBy: by };
  savePolicy(p);
  execLog("core", "emergency", "resume", `Autopilot е възобновен от ${by} (търговията остава спряна до ръчно включване в Risk Manager)`);
  audit("info", "emergency", `Autopilot възобновен от ${by}`);
  bus.emit("emergency", { active: false });
  return p;
}

setQueuePauseCheck(() => getPolicy().emergency.active);

export { recentExecLog };
