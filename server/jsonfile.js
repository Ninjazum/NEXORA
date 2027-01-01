import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./config.js";
import { encryptJson, decryptJson, isEncrypted } from "./core/crypto.js";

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
  } catch {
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
