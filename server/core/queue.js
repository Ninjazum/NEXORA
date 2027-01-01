// Persistent background job queue + scheduler (SQLite-backed).
// • Jobs survive restarts: anything "running" when the server stopped is re-queued on boot.
// • Retries with exponential backoff; every job has an attempt limit.
// • Schedules (daily at HH:MM or every N minutes) enqueue with a slot key, so a slot can never run twice —
//   and a daily slot missed while the PC was off is caught up on boot (within 6 hours).
import { db, tx, uid, execLog } from "./db.js";
import { bus, log } from "../bus.js";

const handlers = new Map(); // type → { run, engine, concurrency }
let paused = () => false; // emergency stop hook (set by policy)
export const setQueuePauseCheck = (fn) => (paused = fn);

export function registerJob(type, run, { engine = "core", concurrency = 1 } = {}) {
  handlers.set(type, { run, engine, concurrency });
}

const parse = (row) => row && { ...row, payload: JSON.parse(row.payload || "{}"), result: row.result ? JSON.parse(row.result) : null };

/** Enqueue a job. With idemKey, enqueuing the same logical job twice is a no-op. Returns the job id (existing one on duplicate). */
export function enqueue(type, payload = {}, { runAt = Date.now(), idemKey = null, maxAttempts = 3, source = "system" } = {}) {
  if (!handlers.has(type)) throw new Error(`Непознат тип задача: ${type}`);
  const id = uid();
  const r = db
    .prepare("INSERT OR IGNORE INTO jobs (id, type, payload, status, run_at, max_attempts, idem_key, source, created_at) VALUES (?, ?, ?, 'queued', ?, ?, ?, ?, ?)")
    .run(id, type, JSON.stringify(payload), runAt, maxAttempts, idemKey, source, Date.now());
  if (r.changes === 0 && idemKey) return db.prepare("SELECT id FROM jobs WHERE idem_key = ?").get(idemKey).id;
  bus.emit("queue.changed");
  return id;
}

export const getJob = (id) => parse(db.prepare("SELECT * FROM jobs WHERE id = ?").get(id));
export const listJobs = (limit = 100) => db.prepare("SELECT * FROM jobs ORDER BY created_at DESC LIMIT ?").all(limit).map(parse);
export function jobStats() {
  const since = Date.now() - 86400_000;
  const rows = db.prepare("SELECT status, COUNT(*) n FROM jobs WHERE created_at >= ? OR status IN ('queued','running') GROUP BY status").all(since);
  return Object.fromEntries(rows.map((r) => [r.status, r.n]));
}

export function cancelJob(id) {
  const r = db.prepare("UPDATE jobs SET status = 'cancelled', finished_at = ? WHERE id = ? AND status = 'queued'").run(Date.now(), id);
  bus.emit("queue.changed");
  return r.changes === 1;
}
export function cancelAllQueued(reason) {
  const r = db.prepare("UPDATE jobs SET status = 'cancelled', last_error = ?, finished_at = ? WHERE status = 'queued'").run(reason, Date.now());
  bus.emit("queue.changed");
  return r.changes;
}
export function retryJob(id) {
  const r = db.prepare("UPDATE jobs SET status = 'queued', run_at = ?, attempts = 0, last_error = NULL WHERE id = ? AND status IN ('failed','cancelled')").run(Date.now(), id);
  bus.emit("queue.changed");
  return r.changes === 1;
}

/** Recovery: jobs interrupted by a shutdown go back to the queue. */
export function recoverInterrupted() {
  const r = db.prepare("UPDATE jobs SET status = 'queued', run_at = ?, last_error = 'прекъсната от рестарт' WHERE status = 'running'").run(Date.now());
  if (r.changes) log("warn", "queue", `Възстановени ${r.changes} прекъснати задачи след рестарт`);
  return r.changes;
}

const running = new Map(); // type → count

async function runJob(job) {
  const h = handlers.get(job.type);
  running.set(job.type, (running.get(job.type) || 0) + 1);
  try {
    const result = await h.run(job.payload, job);
    db.prepare("UPDATE jobs SET status = 'done', result = ?, finished_at = ? WHERE id = ?").run(JSON.stringify(result ?? null), Date.now(), job.id);
  } catch (err) {
    const attempts = job.attempts + 1;
    const final = attempts >= job.max_attempts || err.permanent;
    db.prepare("UPDATE jobs SET status = ?, attempts = ?, last_error = ?, run_at = ?, finished_at = ? WHERE id = ?").run(
      final ? "failed" : "queued", attempts, String(err.message).slice(0, 500), Date.now() + Math.min(3600_000, 30_000 * 2 ** attempts), final ? Date.now() : null, job.id,
    );
    execLog(h.engine, job.type, final ? "failed" : "retry", `${err.message}${final ? "" : ` (опит ${attempts}/${job.max_attempts})`}`, job.id);
    if (final) log("warn", "queue", `Задача ${job.type} се провали: ${err.message}`);
  } finally {
    running.set(job.type, running.get(job.type) - 1);
    bus.emit("queue.changed");
  }
}

function pickDue() {
  if (paused()) return [];
  const now = Date.now();
  const due = db.prepare("SELECT * FROM jobs WHERE status = 'queued' AND run_at <= ? ORDER BY run_at LIMIT 10").all(now);
  const picked = [];
  for (const row of due) {
    const h = handlers.get(row.type);
    if (!h) {
      db.prepare("UPDATE jobs SET status = 'failed', last_error = 'няма обработчик', finished_at = ? WHERE id = ?").run(now, row.id);
      continue;
    }
    if ((running.get(row.type) || 0) + picked.filter((p) => p.type === row.type).length >= h.concurrency) continue;
    const claimed = tx(() => db.prepare("UPDATE jobs SET status = 'running', started_at = ? WHERE id = ? AND status = 'queued'").run(now, row.id).changes === 1);
    if (claimed) picked.push(parse({ ...row, status: "running" }));
  }
  return picked;
}

// ── schedules ────────────────────────────────────────────────

export function upsertSchedule(s) {
  const row = db.prepare("SELECT * FROM schedules WHERE id = ?").get(s.id);
  const v = { label: s.label, engine: s.engine, job_type: s.jobType, payload: JSON.stringify(s.payload || {}), kind: s.kind, time: s.time ?? null, days: s.days ? JSON.stringify(s.days) : null, every_min: s.everyMin ?? null, enabled: s.enabled ? 1 : 0, system: s.system ? 1 : 0 };
  // A new or re-timed schedule starts from the NEXT slot — creating "07:30" at 10:00 must not fire immediately.
  const timingChanged = !row || row.kind !== v.kind || row.time !== v.time || row.days !== v.days || row.every_min !== v.every_min;
  let lastSlot = row?.last_slot ?? null;
  let lastRun = row?.last_run ?? null;
  if (timingChanged) {
    const now = Date.now();
    if (v.kind === "daily") {
      const d = lastDailySlot({ time: v.time, days: s.days || null }, now);
      lastSlot = d ? `d:${dayKey(d)} ${v.time}` : null;
    } else {
      lastRun = now;
      lastSlot = `i:${Math.floor(now / (v.every_min * 60_000))}`;
    }
  }
  if (row) db.prepare("UPDATE schedules SET label=?, engine=?, job_type=?, payload=?, kind=?, time=?, days=?, every_min=?, enabled=?, system=?, last_slot=?, last_run=? WHERE id=?").run(v.label, v.engine, v.job_type, v.payload, v.kind, v.time, v.days, v.every_min, v.enabled, v.system, lastSlot, lastRun, s.id);
  else db.prepare("INSERT INTO schedules (id, label, engine, job_type, payload, kind, time, days, every_min, enabled, system, last_slot, last_run) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)").run(s.id, v.label, v.engine, v.job_type, v.payload, v.kind, v.time, v.days, v.every_min, v.enabled, v.system, lastSlot, lastRun);
  bus.emit("queue.changed");
  return getSchedule(s.id);
}
export const getSchedule = (id) => {
  const r = db.prepare("SELECT * FROM schedules WHERE id = ?").get(id);
  // Present the former built-in label consistently without rewriting saved schedules.
  if (r?.id === "sys:watch" && r.system && r.label === "Jarvis Market Watch") r.label = "Nexora Market Watch";
  return r && { ...r, payload: JSON.parse(r.payload), days: r.days ? JSON.parse(r.days) : null, enabled: Boolean(r.enabled), system: Boolean(r.system) };
};
export const listSchedules = () => db.prepare("SELECT id FROM schedules ORDER BY system, label").all().map((r) => getSchedule(r.id));
/** Seed a schedule only if it does not exist yet (keeps the user's changes). */
export const ensureSchedule = (s) => getSchedule(s.id) || upsertSchedule(s);

const dayKey = (d) => d.toLocaleDateString("sv-SE");

/** The most recent daily slot at or before `now` (or null). */
function lastDailySlot(s, now) {
  const [h, m] = s.time.split(":").map(Number);
  for (let back = 0; back < 8; back++) {
    const d = new Date(now);
    d.setDate(d.getDate() - back);
    d.setHours(h, m, 0, 0);
    if (d.getTime() > now) continue;
    if (!s.days || s.days.includes(d.getDay())) return d;
  }
  return null;
}

function scheduleTick(now = Date.now()) {
  if (paused()) return;
  for (const s of listSchedules()) {
    if (!s.enabled) continue;
    let slot = null;
    if (s.kind === "interval") {
      if (!s.last_run || now - s.last_run >= s.every_min * 60_000) slot = `i:${Math.floor(now / (s.every_min * 60_000))}`;
    } else {
      const d = lastDailySlot(s, now);
      // run the latest slot if we have not run it yet and it is at most 6 hours old (catch-up after the PC was off)
      if (d && now - d.getTime() < 6 * 3600_000) slot = `d:${dayKey(d)} ${s.time}`;
    }
    if (!slot || slot === s.last_slot) continue;
    if (!handlers.has(s.job_type)) continue;
    const late = s.kind === "daily" && slot && now - lastDailySlot(s, now).getTime() > 5 * 60_000;
    enqueue(s.job_type, s.payload, { idemKey: `sched:${s.id}:${slot}`, source: late ? `график (наваксване) · ${s.label}` : `график · ${s.label}` });
    db.prepare("UPDATE schedules SET last_run = ?, last_slot = ? WHERE id = ?").run(now, slot, s.id);
  }
}

let timer = null;
export function startQueue() {
  if (timer) return;
  recoverInterrupted();
  const loop = () => {
    try {
      scheduleTick();
      for (const job of pickDue()) runJob(job);
    } catch (err) {
      log("error", "queue", err.message);
    }
  };
  timer = setInterval(loop, 1000);
  timer.unref?.();
  loop();
}
export function stopQueue() {
  clearInterval(timer);
  timer = null;
}
/** Jobs executing right now in this process (for a graceful shutdown). */
export const runningCount = () => [...running.values()].reduce((s, n) => s + n, 0);
export const _test = { scheduleTick, pickDue, lastDailySlot };
