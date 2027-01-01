// macOS and Linux: ask the NEXORA that holds this data folder to stop (SIGTERM: it finishes its jobs and saves).
// Windows has stop.bat.
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { DATA_DIR } from "../server/config.js";

if (process.platform === "win32") {
  console.log("On Windows use stop.bat.");
  process.exit(1);
}
let pid = null;
try {
  pid = Number(JSON.parse(fs.readFileSync(path.join(DATA_DIR, "nexora.lock"), "utf8")).pid);
} catch {}
// a lock left by a crash can name a PID that now belongs to another program: never signal that one
const isNexora = () => {
  try {
    return /server\/index\.js/.test(execFileSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" }));
  } catch {
    return false;
  }
};
if (!Number.isInteger(pid) || pid <= 1 || !isNexora()) {
  console.log("NEXORA is not running on this folder.");
  process.exit(0);
}
process.kill(pid, "SIGTERM");
for (let i = 0; i < 120 && isNexora(); i++) await new Promise((r) => setTimeout(r, 250));
if (isNexora()) {
  console.error(`NEXORA (PID ${pid}) is still finishing its jobs. Try again in a moment.`);
  process.exit(1);
}
console.log(`NEXORA is stopped (PID ${pid}).`);
