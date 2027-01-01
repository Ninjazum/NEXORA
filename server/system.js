import os from "node:os";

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
  const free = os.freemem();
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
