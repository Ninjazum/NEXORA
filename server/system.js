import os from "node:os";
import { execFile } from "node:child_process";

/** Free + reclaimable bytes from the output of macOS `vm_stat`, or null. */
export function parseVmStat(text) {
  const page = Number(text.match(/page size of (\d+) bytes/)?.[1]);
  const pages = ["free", "inactive", "speculative"].map((k) => Number(text.match(new RegExp(`Pages ${k}:\\s+(\\d+)`))?.[1]));
  return page && pages.every(Number.isFinite) ? page * pages.reduce((a, b) => a + b, 0) : null;
}

// On macOS os.freemem() leaves out memory the system can take back at once, so a healthy Mac would always look full.
let mac = { at: 0, free: null };
/** Memory programs can still use, in bytes. */
export function freeMemory() {
  if (process.platform !== "darwin") return os.freemem();
  if (Date.now() - mac.at > 5000) {
    mac.at = Date.now();
    execFile("/usr/bin/vm_stat", { timeout: 4000 }, (err, out) => (mac.free = err ? null : parseVmStat(out)));
  }
  return mac.free ?? os.freemem();
}
freeMemory(); // the first reading is ready before the dashboard asks

let lastCpu = snapshot();

function snapshot() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const t of Object.values(cpu.times)) total += t;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

/** CPU load since the previous call, 0..100 */
function cpuLoad() {
  const now = snapshot();
  const idle = now.idle - lastCpu.idle;
  const total = now.total - lastCpu.total;
  lastCpu = now;
  return total > 0 ? Math.max(0, Math.min(100, 100 * (1 - idle / total))) : 0;
}

export function systemStats() {
  const total = os.totalmem();
  const free = freeMemory();
  const cpus = os.cpus();
  return {
    ts: Date.now(),
    cpu: Math.round(cpuLoad() * 10) / 10,
    cores: cpus.length,
    cpuModel: cpus[0]?.model?.trim() ?? "unknown",
    memUsed: total - free,
    memTotal: total,
    memPct: Math.round(((total - free) / total) * 1000) / 10,
    uptime: os.uptime(),
    processUptime: process.uptime(),
    hostname: os.hostname(),
    platform: `${os.type()} ${os.release()}`,
    node: process.version,
  };
}
