// npm run restore -- <backup folder>
// Restores a backup into NEXORA_DATA_DIR (default ./data). NEXORA must be stopped.
// The current data folder is moved aside (data.before-restore-…), never deleted.
// If the backup contains a master key (migration bundle), it is written to NEXORA_MASTER_KEY_FILE
// (or the default location) — but never over an existing key.
import fs from "node:fs";
import path from "node:path";
import net from "node:net";

const force = process.argv.includes("--force"); // restore even when the integrity check finds a problem
const src = process.argv.slice(2).find((a) => a !== "--force");
if (!src || !fs.existsSync(path.join(src, "manifest.json"))) {
  console.error("Употреба: npm run restore -- <папка с backup>  (трябва да съдържа manifest.json)");
  process.exit(1);
}
const port = Number(process.env.PORT || 7777);
const busy = await new Promise((resolve) => {
  const s = net.connect({ host: "127.0.0.1", port }, () => (s.destroy(), resolve(true)));
  s.on("error", () => resolve(false));
});
if (busy) {
  console.error(`Порт ${port} е зает — спри NEXORA преди възстановяване.`);
  process.exit(1);
}
// import only after the checks: loading the modules opens the database
const { DATA_DIR } = await import("../server/config.js");
const dataDir = path.resolve(DATA_DIR);
// the DB module opened data/nexora.db on import; restoreBackup moves the folder, so work on a closed handle
const { db } = await import("../server/core/db.js");
db.close();
const { restoreBackup } = await import("../server/core/backup.js");
const { keyFilePath } = await import("../server/core/crypto.js");
const r = restoreBackup(path.resolve(src), dataDir, { keyTarget: process.env.NEXORA_MASTER_KEY ? null : keyFilePath(), force });
console.log(`\n  Възстановени ${r.restored} файла в ${dataDir}${r.previous ? `\n  Старите данни: ${r.previous}` : ""}${r.key ? `\n  Master key записан в ${r.key}` : ""}\n  Стартирай NEXORA.\n`);
process.exit(0);
