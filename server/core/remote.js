// Remote access rules (VPS behind an HTTPS reverse proxy) and HTTP security headers.
//  • local (localhost / 127.0.0.1) works as before
//  • the public host (NEXORA_PUBLIC_URL) is accepted only over HTTPS (X-Forwarded-Proto from a trusted proxy)
//    and, if NEXORA_ALLOW_IPS is set, only from those IPs — webhooks and the MT5 EA stay reachable for everyone
//    because they authenticate themselves (HMAC / tokens)
//  • any other host name → only the self-authenticating endpoints
import net from "node:net";
import { config } from "../config.js";

const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
export const SELF_AUTH = /^\/api\/(webhook\/(tradingview|stripe|shopify\/[\w-]+|support\/[\w-]+)|hooks\/wf\/[\w-]+\/[\w-]+|mt5\/(poll|result|bars))$/;

export const isLocalHost = (host) => LOCAL.test(String(host || ""));
export const isPublicHost = (host) => config.remote.enabled && String(host || "").toLowerCase() === config.remote.publicHost;
/** True when this request reached NEXORA through the public URL (→ 2FA mandatory, Secure cookies). */
export const isRemoteRequest = (req) => isPublicHost(req.headers.host) && !isLocalHost(req.headers.host);

function ipMatches(ip, rule) {
  const clean = String(ip || "").replace(/^::ffff:/, "");
  if (!rule.includes("/")) return clean === rule;
  const [base, bitsStr] = rule.split("/");
  const bits = Number(bitsStr);
  if (net.isIPv4(clean) && net.isIPv4(base)) {
    const toInt = (a) => a.split(".").reduce((n, x) => (n << 8) + Number(x), 0) >>> 0;
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (toInt(clean) & mask) === (toInt(base) & mask);
  }
  return false;
}
export const ipAllowed = (ip) => !config.remote.allowIps.length || config.remote.allowIps.some((r) => ipMatches(ip, r));

/** Decide whether a request may continue. Returns null (ok) or { status, reason }. */
// LeadPilot: the website form and lead capture are public by design (any host, any IP); the client portal is for
// clients from anywhere — HTTPS on the public host, but not limited by YOUR IP allow-list
const LP_PUBLIC = /^\/lp\/v1\//;
const LP_PORTAL = /^\/portal(\/|$)/;
export function checkHost(req) {
  const host = req.headers.host || "";
  if (isLocalHost(host)) return null;
  if (LP_PUBLIC.test(req.path)) return null;
  if (LP_PORTAL.test(req.path) && isPublicHost(host)) return req.secure ? null : { status: 403, reason: "само през HTTPS" };
  const selfAuth = req.method === "POST" && SELF_AUTH.test(req.path);
  if (isPublicHost(host)) {
    if (!req.secure) return selfAuth ? null : { status: 403, reason: "само през HTTPS" };
    if (!selfAuth && !ipAllowed(req.ip)) return { status: 403, reason: `IP ${req.ip} не е в NEXORA_ALLOW_IPS` };
    return null;
  }
  return selfAuth ? null : { status: 403, reason: "непознат хост" };
}

/** Allowed WebSocket origins/hosts for the dashboard. */
export function wsAllowed(req) {
  const host = req.headers.host || "", origin = req.headers.origin || "";
  if (isLocalHost(host)) return !origin || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
  if (!isPublicHost(host)) return false;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  return origin === config.remote.publicUrl && proto === "https";
}

/** Security headers for every response. */
export function securityHeaders(req, res, next) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(), geolocation=(), payment=(), microphone=(self)");
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com", // inline style attributes in the HUD markup
      "font-src 'self' https://fonts.gstatic.com",
      "img-src 'self' data: blob: https:",
      "media-src 'self' blob:", // Creative Studio: voiceovers and videos built in the browser
      "connect-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
    ].join("; "),
  );
  if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  if (req.path.startsWith("/api/")) res.setHeader("Cache-Control", "no-store");
  next();
}
