// Backups of the data folder: a consistent SQLite snapshot (VACUUM INTO, safe while running) + every JSON store.
// Secrets stay encrypted inside the backup — the master key is NOT included (keep it separately!),
// unless you explicitly ask for a migration bundle (--with-key).
import fs from "node:fs";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import path from "node:path";
import { db } from "./db.js";
import { DATA_DIR, ROOT_DIR, config } from "../config.js";
import { keyFilePath } from "./crypto.js";

export const backupRoot = () => config.backup.dir || path.join(path.dirname(path.resolve(DATA_DIR)), "backups");
const stamp = (d = new Date()) => d.toISOString().replace(/[:.]/g, "-").slice(0, 19);

const sha256 = (file) => crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");

/** Is this backup usable? Every file present and unchanged (checksums), the JSON readable and the database intact. */
export function verifyBackup(dir) {
  const problems = [];
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  } catch (err) {
    return { ok: false, problems: [`manifest.json: ${err.message}`] };
  }
  for (const f of manifest.files || []) {
    const file = path.join(dir, f);
    if (!fs.existsSync(file)) {
      problems.push(`липсва ${f}`);
      continue;
    }
    if (manifest.sha256?.[f] && sha256(file) !== manifest.sha256[f]) problems.push(`${f} е променен или повреден`);
    try {
      if (f.endsWith(".db")) {
        const copy = new DatabaseSync(file, { readOnly: true });
        try {
          const r = copy.prepare("PRAGMA quick_check(5)").all().map((x) => Object.values(x)[0]);
          if (r[0] !== "ok") problems.push(`${f}: ${r.join("; ")}`);
        } finally {
          copy.close();
        }
      } else if (f.endsWith(".json")) JSON.parse(fs.readFileSync(file, "utf8"));
    } catch (err) {
      problems.push(`${f}: ${err.message}`);
    }
  }
  return { ok: !problems.length, problems, manifest };
}

/** Create a backup folder. Returns its manifest. The copy is read back and checked; `verified` says whether it is usable. */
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
  const manifest = { app: "NEXORA", version: pkg.version, createdAt: Date.now(), label, files, size, includesMasterKey: key, sha256: Object.fromEntries(files.map((f) => [f, sha256(path.join(dir, f))])) };
  const write = () => fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  write();
  const check = verifyBackup(dir);
  manifest.verified = check.ok;
  if (!check.ok) manifest.problems = check.problems.slice(0, 10);
  write();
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
  const lastGood = auto.find((b) => b.verified !== false); // damaged copies must not push out the last usable one
  for (const b of auto.slice(keep)) {
    if (b === lastGood) continue;
    fs.rmSync(path.join(backupRoot(), b.name), { recursive: true, force: true });
    removed.push(b.name);
  }
  return removed;
}

/**
 * Restore a backup into a data folder. Run only while NEXORA is stopped (the CLI script checks this).
 * The current data is moved aside first, never deleted.
 */
export function restoreBackup(src, dataDir, { keyTarget = null, force = false } = {}) {
  const manifest = JSON.parse(fs.readFileSync(path.join(src, "manifest.json"), "utf8"));
  if (manifest.app !== "NEXORA") throw new Error("Това не е NEXORA backup.");
  for (const f of manifest.files) if (!fs.existsSync(path.join(src, f))) throw new Error(`Липсва ${f} в backup-а.`);
  if (!force) {
    const check = verifyBackup(src); // before anything is moved
    if (!check.ok) throw new Error(`Този backup е повреден и не е възстановен: ${check.problems.join("; ")}. Избери друг или добави --force.`);
  }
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
