import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./config.js";
import { encryptJson, decryptJson, isEncrypted } from "./core/crypto.js";

/**
 * A file that exists but cannot be read must not be lost: the module starts with defaults and its next save would
 * overwrite it. Keep the damaged original next to it, so it can be repaired or restored from a backup.
 */
export function keepUnreadable(file, err) {
  if (err?.code === "ENOENT") return null;
  const copy = `${file}.unreadable-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  try {
    fs.copyFileSync(file, copy);
  } catch {
    return null;
  }
  console.error(`[data] ${path.basename(file)}: не мога да разчета файла (${err.message}). Копие: ${path.basename(copy)}. Започвам с начални стойности.`);
  return copy;
}

/**
 * Like jsonFile, but encrypted at rest (AES-256-GCM, key outside the project folder).
 * A plaintext file from an older version is read once and re-saved encrypted.
 */
export function secureJsonFile(name, defaults) {
  const file = path.join(DATA_DIR, name);
  let value = structuredClone(defaults);
  try {
    const raw = JSON.parse(fs.readFileSync(file, "utf8"));
    value = { ...value, ...(isEncrypted(raw) ? decryptJson(raw) : raw) };
    if (!isEncrypted(raw)) setTimeout(() => api.save(), 0); // migrate plaintext → encrypted
  } catch (err) {
    keepUnreadable(file, err);
    if (err.code !== "ENOENT") console.error(`[secure] ${name}: не мога да разчета (${err.message}) — започвам празно. Липсва ли master.key?`);
  }
  const api = {
    get: () => value,
    set(next) {
      value = next;
      this.save();
    },
    save() {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(file + ".tmp", JSON.stringify(encryptJson(value)));
      fs.renameSync(file + ".tmp", file);
    },
  };
  return api;
}

/** Tiny persisted JSON document in data/. Writes are atomic (temp file + rename). */
export function jsonFile(name, defaults) {
  const file = path.join(DATA_DIR, name);
  let value;
  try {
    value = { ...structuredClone(defaults), ...JSON.parse(fs.readFileSync(file, "utf8")) };
  } catch (err) {
    keepUnreadable(file, err);
    value = structuredClone(defaults);
  }
  return {
    get: () => value,
    set(next) {
      value = next;
      this.save();
    },
    save() {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(file + ".tmp", JSON.stringify(value, null, 2));
      fs.renameSync(file + ".tmp", file);
    },
  };
}
