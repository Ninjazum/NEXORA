// 24/7 operation: crash detection, heartbeat to an external uptime monitor, daily backups,
// graceful shutdown (finish running jobs, checkpoint the database) and a status report.
import fs from "node:fs";
import path from "node:path";
import { db, kvGet, kvSet } from "./db.js";
import { registerJob, ensureSchedule, stopQueue, runningCount, jobStats, enqueue } from "./queue.js";
import { safeFetch } from "./netguard.js";
import { createBackup, pruneBackups, listBackups, backupRoot } from "./backup.js";
import { config, DATA_DIR, ROOT_DIR } from "../config.js";
import { log } from "../bus.js";
import { audit } from "../audit.js";

const startedAt = Date.now();
const VERSION = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version;
let notify = () => {};
let heartbeat = { url: Boolean(config.heartbeatUrl), lastOk: null, lastError: null };

/** Call once at boot. Reports if the previous run ended without a clean shutdown (crash, power loss, kill -9). */
export function bootRuntime({ notifyOwner = null } = {}) {
  if (notifyOwner) notify = notifyOwner;
  const prev = kvGet("runtime", null);
  const crashed = prev && !prev.clean;
  kvSet("runtime", { bootAt: startedAt, clean: false, version: VERSION, pid: process.pid });
  if (crashed) {
    log("warn", "core", `Предишното спиране не е било чисто (старт ${new Date(prev.bootAt).toLocaleString("bg-BG")}). Прекъснатите задачи се пускат отново.`);
    audit("warn", "runtime", "Нечисто спиране преди този старт (срив, рестарт на машината или kill)");
  }
  setTimeout(() => notify("▶ NEXORA стартира", `${config.remote.enabled ? config.remote.publicUrl : "локално"} · v${VERSION}${crashed ? "\n⚠ Предишното спиране не е било чисто — провери Autopilot › Журнал." : ""}`), 5000).unref();
  if (config.heartbeatUrl) {
    const beat = async () => {
      try {
        const r = await safeFetch(config.heartbeatUrl, { method: "GET", signal: AbortSignal.timeout(10000) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        heartbeat = { ...heartbeat, lastOk: Date.now(), lastError: null };
      } catch (err) {
        heartbeat = { ...heartbeat, lastError: `${new Date().toISOString()} ${err.message}` };
      }
    };
    beat();
    setInterval(beat, 5 * 60_000).unref();
  }
}

// ── backups ──
registerJob("system.backup", async ({ label = "auto" } = {}) => {
  const b = createBackup({ label });
  const removed = label === "auto" ? pruneBackups() : [];
  log("ok", "core", `Backup: ${b.files.length} файла · ${(b.size / 1048576).toFixed(1)} MB${removed.length ? ` · изтрити стари: ${removed.length}` : ""}`);
  kvSet("backup.last", { at: Date.now(), dir: b.dir, size: b.size, ok: b.verified });
  if (!b.verified) {
    audit("alert", "backup", `Новият backup не мина проверката: ${b.problems.join("; ")}`);
    await notify("⚠ Backup-ът е повреден", `${b.problems.join("\n")}\nПредишните копия са запазени.`);
    throw new Error(`backup-ът не мина проверката: ${b.problems[0]}`); // the queue tries again
  }
  return { dir: b.dir, size: b.size, removed: removed.length };
}, { engine: "core" });
// ── housekeeping ──
// The scheduler writes a job row per slot (the Strategy Runner alone 1440 a day). Finished slots are only history:
// schedules.last_slot already prevents a repeat. Other jobs stay, because their idempotency keys still protect you.
export function housekeeping(now = Date.now()) {
  const drop = db.prepare("DELETE FROM jobs WHERE idem_key LIKE 'sched:%' AND ((status IN ('done','cancelled') AND finished_at < ?) OR (status = 'failed' AND finished_at < ?))");
  const jobs = Number(drop.run(now - 14 * 86400e3, now - 60 * 86400e3).changes);
  db.exec("PRAGMA optimize");
  const check = db.prepare("PRAGMA quick_check(5)").all().map((x) => Object.values(x)[0]);
  const ok = check[0] === "ok";
  kvSet("db.health", { at: now, ok, problems: ok ? [] : check });
  return { jobs, ok, problems: ok ? [] : check };
}
registerJob("system.housekeeping", async () => {
  const r = housekeeping();
  if (r.jobs) log("info", "core", `Поддръжка: изтрити ${r.jobs} стари записа на графици`);
  if (!r.ok) {
    audit("alert", "database", `Базата данни е повредена: ${r.problems.join("; ")}`);
    await notify("⚠ Базата данни има повреда", `${r.problems.join("\n")}\nСпри NEXORA и възстанови последния проверен backup (npm run restore).`);
  }
  return r;
}, { engine: "core" });
export function initRuntimeSchedules() {
  ensureSchedule({ id: "sys:housekeeping", label: "Поддръжка и проверка на базата", engine: "core", jobType: "system.housekeeping", kind: "daily", time: "03:10", enabled: true, system: true });
  ensureSchedule({ id: "sys:backup", label: "Backup на данните", engine: "core", jobType: "system.backup", kind: "daily", time: "03:30", enabled: true, system: true });
  // the 03:30 slot is missed when the computer is off at night: catch up shortly after start when the last backup is old
  const last = listBackups()[0];
  if (!last || Date.now() - last.createdAt > 26 * 3600e3) {
    enqueue("system.backup", { label: "auto" }, { runAt: Date.now() + 2 * 60e3, idemKey: `backup-catchup:${new Date().toLocaleDateString("sv-SE")}`, source: "наваксване (нямаше скорошен backup)" });
  }
}

// ── graceful shutdown ──
let stopping = false;
export function installShutdown(server, wss) {
  const stop = async (signal) => {
    if (stopping) return;
    stopping = true;
    log("warn", "core", `Спиране (${signal}) — изчаквам текущите задачи…`);
    stopQueue();
    const deadline = Date.now() + (signal === "SIGHUP" ? 7_000 : 20_000); // Windows force-closes a console ~10 s after SIGHUP
    while (runningCount() > 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 250));
    for (const c of wss.clients) c.close(1001, "server shutting down");
    server.closeIdleConnections?.();
    await Promise.race([new Promise((r) => server.close(() => r())), new Promise((r) => setTimeout(r, 3000))]);
    try {
      db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
      kvSet("runtime", { ...kvGet("runtime", {}), clean: runningCount() === 0, stoppedAt: Date.now() });
      db.close();
    } catch {}
    process.exit(0);
  };
  process.on("SIGTERM", () => stop("SIGTERM"));
  process.on("SIGINT", () => stop("SIGINT"));
  // Windows: Ctrl+Break, and closing the start.bat console window (delivered as SIGHUP, ~10 s to finish)
  process.on("SIGBREAK", () => stop("SIGBREAK"));
  process.on("SIGHUP", () => stop("SIGHUP"));
}

function dirSize(dir) {
  let n = 0;
  if (!fs.existsSync(dir)) return 0;
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) n += f.isDirectory() ? dirSize(path.join(dir, f.name)) : fs.statSync(path.join(dir, f.name)).size;
  return n;
}

export function runtimeStatus() {
  const mem = process.memoryUsage();
  const backups = listBackups();
  return {
    version: VERSION,
    node: process.version,
    platform: `${process.platform} ${process.arch}`,
    startedAt,
    uptimeSec: Math.round(process.uptime()),
    memoryMb: Math.round(mem.rss / 1048576),
    dataDir: path.resolve(DATA_DIR),
    dataSizeMb: +(dirSize(DATA_DIR) / 1048576).toFixed(1),
    remote: { enabled: config.remote.enabled, publicUrl: config.remote.publicUrl || null, allowIps: config.remote.allowIps.length, trustProxy: config.remote.trustProxy },
    heartbeat,
    backups: { dir: backupRoot(), keep: config.backup.keep, count: backups.length, last: backups[0] ? { name: backups[0].name, at: backups[0].createdAt, size: backups[0].size, label: backups[0].label } : null, recent: backups.slice(0, 10).map((b) => ({ name: b.name, at: b.createdAt, size: b.size, label: b.label, verified: b.verified ?? null })) },
    jobs: jobStats(),
  };
}
