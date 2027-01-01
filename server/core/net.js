// Network monitor and offline guard — loaded FIRST, before anything can connect.
// Every outgoing TCP/TLS connection of the NEXORA process goes through net.connect / net.createConnection /
// tls.connect (fetch, the AI SDKs, discord.js, Telegram, SMTP, WebSockets all end up there). We wrap them to:
//   • record every remote host: how many connections, when, from which NEXORA module, and whether it was blocked
//   • BLOCK every non-local connection while "strict-offline" is on (or during an offline drill) — the connection
//     fails like a network error, so callers handle it as "no internet"
// Local addresses (localhost, 127.x, ::1, named pipes) are never blocked: MT5 bridge, Ollama, the browser.
// Limit: child processes (plugins in their sandbox, Python workers) are separate processes and not covered here;
// the Python workers run with HF_HUB_OFFLINE and no network use, plugins are listed in KNOWN-LIMITATIONS.
import net from "node:net";
import tls from "node:tls";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SERVER_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const hosts = new Map(); // host:port → { host, port, count, blocked, firstAt, lastAt, modules: Set }
let offlineCheck = () => false;
let drill = 0; // > 0 while an offline drill runs
const listeners = new Set();
export const setOfflineCheck = (fn) => (offlineCheck = fn);
export const enforcing = () => drill > 0 || Boolean(offlineCheck());
export class OfflineBlockedError extends Error {
  constructor(host) {
    super(`Блокирано: режим „строго офлайн“ — връзка към ${host} не е разрешена`);
    this.code = "ENOTALLOWED_OFFLINE";
    this.offline = true;
  }
}

export function isLocalHost(h) {
  const s = String(h || "").replace(/^\[|\]$/g, "").toLowerCase();
  return !s || s === "localhost" || s === "::1" || s === "0:0:0:0:0:0:0:1" || /^127\.\d+\.\d+\.\d+$/.test(s) || /^::ffff:127\./.test(s) || s.endsWith(".localhost");
}
/** host / port from the many call shapes of net.connect / tls.connect. */
function target(args) {
  const [a, b] = args;
  if (a && typeof a === "object" && !Array.isArray(a)) {
    if (a.path) return { local: true, host: a.path, port: null };
    return { host: a.host || a.hostname || a.servername || "localhost", port: a.port ?? null };
  }
  if (typeof a === "number" || /^\d+$/.test(String(a))) return { host: typeof b === "string" ? b : "localhost", port: Number(a) };
  if (typeof a === "string") return { local: true, host: a, port: null }; // a pipe / socket path
  return { host: "localhost", port: null };
}
/** The NEXORA file that opened the connection (first stack frame inside server/, outside node_modules). */
function origin() {
  const lines = String(new Error().stack || "").split("\n").slice(3);
  for (const l of lines) {
    const m = l.match(/\((?:file:\/\/\/)?(.+?):\d+:\d+\)|at (?:file:\/\/\/)?(.+?):\d+:\d+/);
    const f = (m?.[1] || m?.[2] || "").replace(/\\/g, "/");
    if (f.includes("/server/") && !f.includes("node_modules") && !f.endsWith("/core/net.js")) return path.relative(SERVER_DIR, f.replace(/^\/(?=[A-Za-z]:)/, "")).replace(/\\/g, "/");
  }
  return lines.some((l) => l.includes("node_modules")) ? "библиотека (node_modules)" : "?";
}
function note(t, blocked) {
  const key = `${t.host}:${t.port ?? ""}`;
  const now = Date.now();
  const e = hosts.get(key) || { host: t.host, port: t.port, count: 0, blocked: 0, firstAt: now, lastAt: now, modules: new Set() };
  e.count++;
  if (blocked) e.blocked++;
  e.lastAt = now;
  if (e.modules.size < 8) e.modules.add(origin());
  hosts.set(key, e);
  for (const fn of listeners) try {
    fn({ ...t, blocked });
  } catch {}
}
/** A socket that fails right away like an unreachable network (callers see a normal connection error). */
function refused(host, Kind = net.Socket) {
  const s = new Kind();
  process.nextTick(() => s.destroy(new OfflineBlockedError(host)));
  return s;
}
function wrap(orig, Kind) {
  return function guarded(...args) {
    const t = target(args);
    if (t.local || isLocalHost(t.host)) return orig.apply(this, args);
    const block = enforcing();
    note(t, block);
    if (block) return refused(t.host, Kind);
    return orig.apply(this, args);
  };
}
if (!net.connect.__nexora) {
  const c = wrap(net.connect, net.Socket), cc = wrap(net.createConnection, net.Socket), t = wrap(tls.connect, net.Socket);
  c.__nexora = cc.__nexora = t.__nexora = true;
  net.connect = c;
  net.createConnection = cc;
  tls.connect = t;
}

/** What has this process connected to (non-local), newest first. */
export function networkReport() {
  return {
    enforcing: enforcing(),
    drill: drill > 0,
    hosts: [...hosts.values()].sort((a, b) => b.lastAt - a.lastAt).map((e) => ({ ...e, modules: [...e.modules] })),
  };
}
export const resetNetworkReport = () => hosts.clear();
export function onConnection(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
/** Run fn with everything non-local blocked (the offline drill). */
export async function withOfflineDrill(fn) {
  drill++;
  try {
    return await fn();
  } finally {
    drill--;
  }
}
