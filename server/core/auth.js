// Login for the dashboard. Defence in layers:
//  • password (scrypt) • HttpOnly + SameSite=Strict session cookie (+ Secure over HTTPS)
//  • every state-changing API call must carry the X-NEXORA header (a cross-site form cannot set it)
//  • rate-limited logins per IP and globally, audited failures
//  • two-factor (TOTP): optional on this computer, MANDATORY for remote access (VPS / public URL)
//  • remote first-time setup needs a one-time setup token from the server log (or NEXORA_SETUP_TOKEN),
//    so nobody on the internet can claim a fresh installation
import crypto from "node:crypto";
import { db, kvGet, kvSet } from "./db.js";
import { audit } from "../audit.js";
import { encryptJson, decryptJson } from "./crypto.js";
import { newSecret, verifyTotp, otpauthUri } from "./totp.js";

const COOKIE = "nx_session";
const TTL = 7 * 86400_000;

const scrypt = (pw, salt) => crypto.scryptSync(pw, salt, 64, { N: 16384, r: 8, p: 1 }).toString("base64");
const hashToken = (t) => crypto.createHash("sha256").update(t).digest("base64");
const fail = (message, status = 400, extra = {}) => Object.assign(new Error(message), { status, extra });

export const isSetUp = () => Boolean(kvGet("auth", null));

// ── remote setup token ──
let setupToken = null;
export function remoteSetupToken(fromEnv = "") {
  if (isSetUp()) return null;
  setupToken ||= fromEnv || crypto.randomBytes(9).toString("base64url");
  return setupToken;
}
function checkSetupToken(given) {
  const want = setupToken;
  if (!want) return false;
  const a = Buffer.from(String(given || "")), b = Buffer.from(want);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function validate(pw) {
  if (typeof pw !== "string" || pw.length < 10) throw fail("Паролата трябва да е поне 10 символа.");
}

function checkPassword(pw) {
  const a = kvGet("auth", null);
  if (!a || typeof pw !== "string") return false;
  const h = Buffer.from(scrypt(pw, a.salt), "base64");
  const stored = Buffer.from(a.hash, "base64");
  return h.length === stored.length && crypto.timingSafeEqual(h, stored);
}

// ── two-factor ──
const pendingEnroll = new Map(); // id → { secret, at }
export function startEnrollment() {
  for (const [k, v] of pendingEnroll) if (Date.now() - v.at > 10 * 60_000) pendingEnroll.delete(k);
  const id = crypto.randomBytes(12).toString("base64url");
  const secret = newSecret();
  pendingEnroll.set(id, { secret, at: Date.now() });
  return { enrollId: id, secret, uri: otpauthUri(secret, "dashboard") };
}
export const totpEnabled = () => Boolean(kvGet("auth.totp", null)?.box);
function totpState() {
  const t = kvGet("auth.totp", null);
  return t?.box ? { ...t, secret: decryptJson(t.box).secret } : null;
}
function confirmEnrollment(enrollId, code) {
  const p = pendingEnroll.get(String(enrollId || ""));
  if (!p) throw fail("Регистрацията на 2FA изтече — започни отново.", 400, { enrollExpired: true });
  const ctr = verifyTotp(p.secret, code);
  if (ctr == null) throw fail("Грешен код от приложението за удостоверяване.", 401, { need2fa: true });
  pendingEnroll.delete(enrollId);
  kvSet("auth.totp", { box: encryptJson({ secret: p.secret }), enabledAt: Date.now(), lastCounter: ctr });
  audit("info", "auth", "Двуфакторното удостоверяване (2FA) е включено");
}
function checkTotp(code) {
  const t = totpState();
  const ctr = verifyTotp(t.secret, code, { lastCounter: t.lastCounter ?? -1 });
  if (ctr == null) return false;
  kvSet("auth.totp", { box: kvGet("auth.totp").box, enabledAt: t.enabledAt, lastCounter: ctr }); // a code works once
  return true;
}

/** Turn 2FA on from an existing session (this computer). */
export const enable2fa = (enrollId, code) => confirmEnrollment(enrollId, code);
export function disable2fa(pw, code, { remote = false } = {}) {
  if (remote) throw fail("2FA е задължителна при отдалечен достъп и не може да се изключи оттам.", 403);
  if (!checkPassword(pw)) throw fail("Грешна парола.", 401);
  if (totpEnabled() && !checkTotp(code)) throw fail("Грешен код.", 401);
  kvSet("auth.totp", null);
  audit("warn", "auth", "Двуфакторното удостоверяване (2FA) е изключено");
}

// ── setup / login ──
export function setupPassword(pw, { remote = false, token = "", enrollId = "", code = "" } = {}) {
  if (isSetUp()) throw fail("Паролата вече е зададена.");
  if (remote && !checkSetupToken(token)) {
    audit("warn", "auth", "Опит за първоначална настройка с грешен setup токен");
    throw fail("Нужен е setup токенът от лога на сървъра.", 403, { needSetupToken: true });
  }
  validate(pw);
  if (remote) {
    if (!enrollId) throw fail("При отдалечен достъп 2FA е задължителна.", 428, { enroll: startEnrollment() });
    confirmEnrollment(enrollId, code);
  }
  const salt = crypto.randomBytes(16).toString("base64");
  kvSet("auth", { salt, hash: scrypt(pw, salt), createdAt: Date.now() });
  setupToken = null;
  audit("info", "auth", `Паролата за NEXORA е зададена${remote ? " (отдалечено, с 2FA)" : ""}`);
}

export function changePassword(oldPw, newPw) {
  if (!checkPassword(oldPw)) throw fail("Грешна текуща парола.", 401);
  validate(newPw);
  const salt = crypto.randomBytes(16).toString("base64");
  kvSet("auth", { salt, hash: scrypt(newPw, salt), createdAt: Date.now() });
  db.prepare("DELETE FROM sessions").run(); // sign out everywhere
  audit("info", "auth", "Паролата е сменена — всички сесии са прекратени");
}

const perIp = new Map(); // ip → [timestamps]
const all = [];
function rateLimit(ip) {
  const now = Date.now();
  while (all.length && all[0] < now - 60_000) all.shift();
  const mine = (perIp.get(ip) || []).filter((t) => t > now - 60_000);
  perIp.set(ip, mine);
  if (mine.length >= 5 || all.length >= 30) throw fail("Твърде много опити. Изчакай минута.", 429);
  return () => {
    mine.push(now);
    all.push(now);
  };
}

/**
 * opts.remote: the request came through the public URL → 2FA is mandatory (enrolled on the spot if missing).
 * Returns the session token.
 */
export function login(pw, ip, agent, { remote = false, code = "", enrollId = "" } = {}, justSetUp = false) {
  const strike = rateLimit(ip);
  if (!checkPassword(pw)) {
    strike();
    audit("warn", "auth", `Неуспешен вход от ${ip}`);
    throw fail("Грешна парола.", 401);
  }
  if (justSetUp) {
    // first session right after setup (2FA, if any, was verified while enrolling)
  } else if (totpEnabled()) {
    if (!code) throw fail("Въведи 6-цифрения код от приложението за удостоверяване.", 401, { need2fa: true });
    if (!checkTotp(code)) {
      strike();
      audit("warn", "auth", `Грешен 2FA код от ${ip}`);
      throw fail("Грешен или вече използван код.", 401, { need2fa: true });
    }
  } else if (remote) {
    if (!enrollId) throw fail("Отдалеченият достъп изисква 2FA. Сканирай ключа в приложение за удостоверяване.", 428, { enroll: startEnrollment() });
    confirmEnrollment(enrollId, code);
  }
  const token = crypto.randomBytes(32).toString("base64url");
  const now = Date.now();
  db.prepare("INSERT INTO sessions (token_hash, created_at, expires_at, agent) VALUES (?, ?, ?, ?)").run(hashToken(token), now, now + TTL, `${String(agent || "").slice(0, 110)} · ${String(ip).slice(0, 45)}${remote ? " · remote" : ""}`);
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
  audit("info", "auth", `Вход в NEXORA от ${ip}${remote ? " (отдалечено)" : ""}`);
  return token;
}

export function logout(token) {
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(hashToken(token));
}

export function listSessions(currentToken) {
  const cur = currentToken ? hashToken(currentToken) : null;
  return db.prepare("SELECT token_hash, created_at, expires_at, agent FROM sessions WHERE expires_at > ? ORDER BY created_at DESC").all(Date.now()).map((s) => ({ id: s.token_hash.slice(0, 10), createdAt: s.created_at, expiresAt: s.expires_at, agent: s.agent, current: s.token_hash === cur }));
}
export function revokeOtherSessions(currentToken) {
  const r = db.prepare("DELETE FROM sessions WHERE token_hash != ?").run(hashToken(currentToken || ""));
  audit("info", "auth", `Прекратени ${r.changes} други сесии`);
  return r.changes;
}

export function cookieToken(header) {
  const m = String(header || "").match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

export function validSession(token) {
  if (!token) return false;
  const row = db.prepare("SELECT expires_at FROM sessions WHERE token_hash = ?").get(hashToken(token));
  return Boolean(row && row.expires_at > Date.now());
}

export const sessionCookie = (token, secure = false) => `${COOKIE}=${encodeURIComponent(token)}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${TTL / 1000}${secure ? "; Secure" : ""}`;
export const clearCookie = (secure = false) => `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0${secure ? "; Secure" : ""}`;

// Endpoints that authenticate themselves with their own secret (EA token, webhook secret) or are public.
const OPEN = [
  ["POST", /^\/api\/webhook\/tradingview$/],
  ["POST", /^\/api\/webhook\/shopify\/[\w-]+$/], // HMAC-signed by Shopify
  ["POST", /^\/api\/webhook\/support\/[\w-]+$/], // secret token in the URL
  ["POST", /^\/api\/webhook\/stripe$/], // Stripe-Signature (HMAC), only when STRIPE_WEBHOOK_SECRET is set
  ["POST", /^\/api\/hooks\/wf\/[\w-]+\/[\w-]+$/], // Automation Builder webhook trigger: secret in the URL
  ["POST", /^\/api\/mt5\/(poll|result|bars)$/],
  ["GET", /^\/api\/health$/],
  ["*", /^\/api\/auth\//],
];

export function authMiddleware(req, res, next) {
  if (!req.path.startsWith("/api/")) return next();
  if (OPEN.some(([m, re]) => (m === "*" || m === req.method) && re.test(req.path))) return next();
  if (!validSession(cookieToken(req.headers.cookie))) return res.status(401).json({ error: "Нужен е вход.", auth: true });
  if (req.method !== "GET" && req.headers["x-nexora"] !== "1") return res.status(403).json({ error: "Липсва X-NEXORA заглавка (CSRF защита)." });
  next();
}
