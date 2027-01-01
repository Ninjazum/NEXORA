// Encryption at rest for API credentials (AES-256-GCM).
// The master key lives OUTSIDE the project folder (so zipping or sharing NEXORA never includes it):
//   NEXORA_MASTER_KEY (base64, 32 bytes)  or  %APPDATA%\NEXORA\master.key  (~/.nexora/master.key elsewhere)
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

export function keyFilePath() {
  if (process.env.NEXORA_MASTER_KEY_FILE) return process.env.NEXORA_MASTER_KEY_FILE;
  const base = process.env.APPDATA ? path.join(process.env.APPDATA, "NEXORA") : path.join(os.homedir(), ".nexora");
  return path.join(base, "master.key");
}

let cached = null;
export function masterKey() {
  if (cached) return cached;
  if (process.env.NEXORA_MASTER_KEY) {
    const k = Buffer.from(process.env.NEXORA_MASTER_KEY, "base64");
    if (k.length !== 32) throw new Error("NEXORA_MASTER_KEY трябва да е 32 байта в base64.");
    return (cached = k);
  }
  const file = keyFilePath();
  if (fs.existsSync(file)) {
    const k = Buffer.from(fs.readFileSync(file, "utf8").trim(), "base64");
    if (k.length === 32) return (cached = k);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const k = crypto.randomBytes(32);
  fs.writeFileSync(file, k.toString("base64"), { mode: 0o600 });
  return (cached = k);
}
export const masterKeyLocation = () => (process.env.NEXORA_MASTER_KEY ? "NEXORA_MASTER_KEY (env)" : keyFilePath());

export function encryptJson(value) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv("aes-256-gcm", masterKey(), iv);
  const data = Buffer.concat([c.update(JSON.stringify(value), "utf8"), c.final()]);
  return { enc: "aes-256-gcm", v: 1, iv: iv.toString("base64"), tag: c.getAuthTag().toString("base64"), data: data.toString("base64") };
}

export function decryptJson(box) {
  const d = crypto.createDecipheriv("aes-256-gcm", masterKey(), Buffer.from(box.iv, "base64"));
  d.setAuthTag(Buffer.from(box.tag, "base64"));
  return JSON.parse(Buffer.concat([d.update(Buffer.from(box.data, "base64")), d.final()]).toString("utf8"));
}

export const isEncrypted = (x) => x && typeof x === "object" && x.enc === "aes-256-gcm" && x.data;
