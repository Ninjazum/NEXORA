// One NEXORA per data folder. Two processes on the same database and JSON files would run every schedule twice and
// overwrite each other's files (that is how a secrets file got corrupted once). Imported FIRST by index.js, before any
// module opens the data. A lock left by a crashed process (its PID no longer alive, or from before this boot) is ignored.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DATA_DIR } from "../config.js";

const file = path.join(DATA_DIR, "nexora.lock");
const bootAt = Date.now() - os.uptime() * 1000;

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code === "EPERM"; // exists but not ours to signal
  }
}

if (process.env.NEXORA_IGNORE_LOCK !== "1") {
  try {
    const other = JSON.parse(fs.readFileSync(file, "utf8"));
    if (other.pid !== process.pid && other.startedAt > bootAt && alive(other.pid)) {
      console.error(`\n  NEXORA вече работи върху тези данни (PID ${other.pid}, порт ${other.port ?? "?"}, от ${new Date(other.startedAt).toLocaleString("bg-BG")}).\n  Второ копие не стартира, за да не се дублират графиците и да не се повредят файловете.\n  Ползвай отвореното копие (http://localhost:${other.port ?? 7777}) или първо го затвори.\n  (Ако си сигурен, че няма друго копие: изтрий ${file})\n`);
      process.exit(1);
    }
  } catch {}
}
fs.mkdirSync(DATA_DIR, { recursive: true });
fs.writeFileSync(file, JSON.stringify({ pid: process.pid, startedAt: Date.now(), port: Number(process.env.PORT) || 7777 }));
process.on("exit", () => {
  try {
    if (JSON.parse(fs.readFileSync(file, "utf8")).pid === process.pid) fs.rmSync(file, { force: true });
  } catch {}
});
