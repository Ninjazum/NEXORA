// Two-factor authentication: TOTP (RFC 6238, SHA-1, 30 s, 6 digits) — works with Google Authenticator,
// Microsoft Authenticator, Authy, 1Password, Bitwarden … No external dependency.
import crypto from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Encode(buf) {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str).toUpperCase().replace(/[\s=-]/g, "");
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const i = B32.indexOf(ch);
    if (i < 0) throw new Error("Невалиден base32 ключ.");
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export const newSecret = () => base32Encode(crypto.randomBytes(20));

/** HOTP value for a counter (RFC 4226). */
export function hotp(secret, counter, digits = 6) {
  const key = Buffer.isBuffer(secret) ? secret : base32Decode(secret);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = crypto.createHmac("sha1", key).update(msg).digest();
  const off = h[h.length - 1] & 15;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export const counterAt = (ms = Date.now(), step = 30) => Math.floor(ms / 1000 / step);

/**
 * Check a 6-digit code within ±window steps. Returns the matched counter, or null.
 * Pass lastCounter to reject a code that was already used (replay protection).
 */
export function verifyTotp(secret, code, { window = 1, lastCounter = -1, now = Date.now() } = {}) {
  const c = String(code || "").replace(/\s/g, "");
  if (!/^\d{6}$/.test(c)) return null;
  const base = counterAt(now);
  for (let w = -window; w <= window; w++) {
    const ctr = base + w;
    if (ctr <= lastCounter) continue;
    const expect = hotp(secret, ctr);
    if (crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(c))) return ctr;
  }
  return null;
}

export const otpauthUri = (secret, label = "NEXORA", issuer = "NEXORA") => `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(label)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
