// Backups of the data folder: a consistent SQLite snapshot (VACUUM INTO, safe while running) + every JSON store.
// Secrets stay encrypted inside the backup — the master key is NOT included (keep it separately!),
// unless you explicitly ask for a migration bundle (--with-key).
import fs from "node:fs";
import path from "node:path";
import { db } from "./db.js";
import { DATA_DIR, ROOT_DIR, config } from "../config.js";
import { keyFilePath } from "./crypto.js";

export const backupRoot = () => config.backup.dir || path.join(path.dirname(path.resolve(DATA_DIR)), "backups");
const stamp = (d = new Date()) => d.toISOString().replace(/[:.]/g, "-").slice(0, 19);

/** Create a backup folder. Returns its manifest. */
export function createBackup({ label = "auto", withKey = false } = {}) {
  const root = backupRoot();
  fs.mkdirSync(root, { recursive: true });
  const dir = path.join(root, `nexora-${stamp()}-${label.replace(/[^\w-]/g, "")}`);
  fs.mkdirSync(dir);
  const dbFile = path.join(dir, "nexora.db");
  db.exec(`VACUUM INTO '${dbFile.replace(/'/g, "''")}'`); // transactionally consistent copy
  const files = ["nexora.db"];
  for (const f of fs.readdirSync(DATA_DIR)) {
    if (!f.endsWith(".json")) continue;
    fs.copyFileSync(path.join(DATA_DIR, f), path.join(dir, f));
    files.push(f);
  }
  let key = false;
  if (withKey) {
    const kf = keyFilePath();
    if (fs.existsSync(kf)) {
      fs.copyFileSync(kf, path.join(dir, "master.key"));
      key = true;
    }
  }
  const size = files.reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8"));
  const manifest = { app: "NEXORA", version: pkg.version, createdAt: Date.now(), label, files, size, includesMasterKey: key };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { dir, ...manifest };
}

export function listBackups() {
  const root = backupRoot();
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .filter((d) => d.startsWith("nexora-"))
    .map((d) => {
      try {
        return { name: d, ...JSON.parse(fs.readFileSync(path.join(root, d, "manifest.json"), "utf8")) };
      } catch {
        return null; // incomplete / foreign folder
      }
    })
    .filter(Boolean)
    .sort((a, b) => b.createdAt - a.createdAt);
}

/** Keep the newest `keep` automatic backups (manual / migration ones are never deleted automatically). */
export function pruneBackups(keep = config.backup.keep) {
  const auto = listBackups().filter((b) => b.label === "auto");
  const removed = [];
  for (const b of auto.slice(keep)) {
    fs.rmSync(path.join(backupRoot(), b.name), { recursive: true, force: true });
    removed.push(b.name);
  }
  return removed;
}

/**
 * Restore a backup into a data folder. Run only while NEXORA is stopped (the CLI script checks this).
 * The current data is moved aside first, never deleted.
 */
export function restoreBackup(src, dataDir, { keyTarget = null } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "manifest.json"), "utf8"));
  if (manifest.app !== "NEXORA") throw new Error("Това не е NEXORA backup.");
  for (const f of manifest.files) if (!fs.existsSync(path.join(src, f))) throw new Error(`Липсва ${f} в backup-а.`);
  let aside = null;
  if (fs.existsSync(dataDir) && fs.readdirSync(dataDir).length) {
    aside = `${dataDir.replace(/[\\/]+$/, "")}.before-restore-${stamp()}`;
    fs.renameSync(dataDir, aside);
  }
  fs.mkdirSync(dataDir, { recursive: true });
  for (const f of manifest.files) fs.copyFileSync(path.join(src, f), path.join(dataDir, f));
  let key = null;
  if (manifest.includesMasterKey && keyTarget) {
    if (fs.existsSync(keyTarget)) throw new Error(`Вече има master key в ${keyTarget} — няма да го презапиша. Премести го ръчно, ако наистина искаш.`);
    fs.mkdirSync(path.dirname(keyTarget), { recursive: true });
    fs.copyFileSync(path.join(src, "master.key"), keyTarget);
    key = keyTarget;
  }
  return { restored: manifest.files.length, previous: aside, key };
}
