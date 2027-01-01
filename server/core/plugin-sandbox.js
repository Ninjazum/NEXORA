// Plugin sandbox host. Every enabled plugin runs in its OWN child process under Node's permission model:
//   • file system: read-only, and only its own folder (+ the zod library) — no .env, no database, no other files
//   • no writing files, no child processes, no worker threads, no native addons
//   • an empty environment: no API keys, tokens or passwords
//   • every NEXORA call is a message checked HERE against plugin.json permissions, with rate limits
//   • capability runs have a hard timeout; a hung or crashed plugin is killed and restarted (max 3 per hour)
//   • INTEGRITY: the plugin's files are hashed when you enable it; if they change later, it is not loaded until you
//     review and enable it again
// Note: Node 22 cannot restrict network access by permission — a plugin can open connections, but it has nothing
// secret to send except what its own permissions let it read through NEXORA.
import { fork } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { kvGet, kvSet } from "./db.js";
import { log } from "../bus.js";
import { audit } from "../audit.js";
import { ROOT_DIR } from "../config.js";

// The permission model compares real paths, and import() resolves links first. Without realpath no plugin would load when
// NEXORA or its data is behind a link (on macOS the temp folder /var is one).
const RUNNER = fs.realpathSync(fileURLToPath(new URL("./plugin-runner.mjs", import.meta.url)));
const ZOD_DIR = path.join(ROOT_DIR, "node_modules", "zod");
const LIMITS = { rpcPerMin: 120, aiText: 20, notify: 10, addTask: 30, requestAction: 20 }; // per hour unless noted

/** sha256 over every file of the plugin folder (sorted paths + contents). */
export function pluginHash(dir) {
  const h = crypto.createHash("sha256");
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (e.isFile()) h.update(path.relative(dir, p).replace(/\\/g, "/")).update("\0").update(fs.readFileSync(p)).update("\0");
    }
  };
  walk(dir);
  return h.digest("hex");
}
export const approvedHashes = () => kvGet("plugins.approved", {});
export function approvePlugin(id, dir, by = "ти") {
  const hash = pluginHash(dir);
  kvSet("plugins.approved", { ...approvedHashes(), [id]: { hash, at: Date.now(), by } });
  audit("warn", "plugins", `Плъгин „${id}“ е одобрен (sha256 ${hash.slice(0, 12)}…) от ${by}`);
  return hash;
}

const sandboxes = new Map(); // id → sandbox
export const sandboxStatus = () => Object.fromEntries([...sandboxes.entries()].map(([id, s]) => [id, { running: Boolean(s.child && !s.child.killed && s.child.exitCode == null), ready: s.ready, restarts: s.restarts.length, lastError: s.lastError, pid: s.child?.pid ?? null }]));

/**
 * Start (or restart) a plugin in its sandbox. deps: { addTask, notify, aiText, requestAction }.
 * Resolves with { caps: [meta] } when the plugin registered, rejects on error or after 15 s.
 */
export function startSandbox(m, deps) {
  const old = sandboxes.get(m.id);
  if (old?.child) old.child.kill();
  const s = old || { id: m.id, restarts: [], usage: new Map(), ready: false, lastError: null, caps: [], runs: new Map() };
  sandboxes.set(m.id, s);
  s.ready = false;
  const has = (p) => m.permissions.includes(p);
  const count = (key, limit, windowMs) => {
    const now = Date.now();
    const arr = (s.usage.get(key) || []).filter((t) => now - t < windowMs);
    if (arr.length >= limit) return false;
    arr.push(now);
    s.usage.set(key, arr);
    return true;
  };
  const dir = fs.realpathSync(m.dir), zod = fs.realpathSync(ZOD_DIR);
  const entry = path.resolve(dir, m.entry);
  const child = fork(RUNNER, [], {
    execArgv: ["--experimental-permission", `--allow-fs-read=${dir}`, `--allow-fs-read=${RUNNER}`, `--allow-fs-read=${zod}`, "--max-old-space-size=128", "--disable-warning=ExperimentalWarning"],
    env: { NEXORA_PLUGIN: JSON.stringify({ id: m.id, entry: pathToFileURL(entry).href, zod: pathToFileURL(path.join(zod, "index.js")).href }), ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    serialization: "json",
  });
  s.child = child;
  const out = (d) => log("info", "plugins", `[${m.id}] ${String(d).trim().slice(0, 300)}`);
  child.stdout.on("data", out);
  child.stderr.on("data", out);
  const handlers = {
    log: async ([text]) => log("info", "plugins", `[${m.id}] ${text}`),
    addTask: async ([t]) => {
      if (!has("tasks")) throw new Error("няма право „tasks“");
      if (!count("addTask", LIMITS.addTask, 3600e3)) throw new Error("лимит на задачите за час");
      const r = deps.addTask({ title: String(t?.title || "").slice(0, 200), dept: t?.dept || "assistant", priority: ["low", "normal", "high"].includes(t?.priority) ? t.priority : "normal", createdBy: `плъгин ${m.name}` });
      return { id: r.id, title: r.title };
    },
    notify: async ([title, text]) => {
      if (!has("notify")) throw new Error("няма право „notify“");
      if (!count("notify", LIMITS.notify, 3600e3)) throw new Error("лимит на известията за час");
      await deps.notify(`[${m.name}] ${title.slice(0, 120)}`, text.slice(0, 1500));
      return { ok: true };
    },
    aiText: async ([prompt]) => {
      if (!has("ai")) throw new Error("няма право „ai“");
      if (!count("aiText", LIMITS.aiText, 3600e3)) throw new Error("лимит на AI заявките за час");
      return await deps.aiText(prompt);
    },
    requestAction: async ([id, payload, opts]) => {
      if (!has(`action:${id}`)) throw new Error(`няма право „action:${id}“`);
      if (!count("requestAction", LIMITS.requestAction, 3600e3)) throw new Error("лимит на действията за час");
      const r = await deps.requestAction(id, payload, { idemKey: opts?.idemKey ? `plugin:${m.id}:${String(opts.idemKey).slice(0, 80)}` : null, trigger: "auto", requestedBy: `плъгин ${m.name}` });
      return { status: r.status, id: r.id ?? null };
    },
    "storage.get": async ([k, d]) => {
      if (!has("storage")) throw new Error("няма право „storage“");
      return kvGet(`plugin.${m.id}.${k.slice(0, 60)}`, d);
    },
    "storage.set": async ([k, v]) => {
      if (!has("storage")) throw new Error("няма право „storage“");
      if (JSON.stringify(v ?? null).length > 100_000) throw new Error("стойността е твърде голяма");
      kvSet(`plugin.${m.id}.${k.slice(0, 60)}`, v);
      return { ok: true };
    },
  };
  return new Promise((resolve, reject) => {
    const caps = [];
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error("плъгинът не се зареди за 15 сек."));
    }, 15000);
    child.on("message", async (msg) => {
      if (msg.t === "rpc") {
        let result = null, error = null;
        try {
          if (!count("rpc", LIMITS.rpcPerMin, 60e3)) throw new Error("твърде много заявки");
          const h = handlers[msg.method];
          if (!h) throw new Error(`непознато действие ${msg.method}`);
          result = await h(msg.args || []);
        } catch (err) {
          error = err.message;
          if (/няма право/.test(error)) audit("warn", "plugins", `Плъгин „${m.name}“: отказано ${msg.method} (${error})`);
        }
        if (child.connected) child.send({ t: "rpc-result", id: msg.id, result, error });
      } else if (msg.t === "cap") caps.push(msg.cap);
      else if (msg.t === "ready") {
        clearTimeout(timer);
        s.ready = true;
        s.caps = caps;
        resolve({ caps });
      } else if (msg.t === "fatal") {
        clearTimeout(timer);
        s.lastError = msg.error;
        reject(new Error(msg.error));
      } else if (msg.t === "run-result") {
        const p = s.runs.get(msg.id);
        if (!p) return;
        s.runs.delete(msg.id);
        clearTimeout(p.timer);
        msg.error ? p.reject(new Error(msg.error)) : p.resolve(msg.result);
      }
    });
    child.on("exit", (code) => {
      s.ready = false;
      for (const [, p] of s.runs) p.reject(new Error(`плъгинът спря (код ${code})`));
      s.runs.clear();
      if (code && code !== 0 && !s.stopping) {
        s.lastError = s.lastError || `спря с код ${code}`;
        log("warn", "plugins", `Плъгин „${m.name}“ спря (код ${code})`);
      }
    });
  });
}

/** Run a capability inside the sandbox with a hard timeout; a hung plugin is killed and restarted (≤ 3 / hour). */
export function runInSandbox(m, deps, capId, params, mission, timeoutMs) {
  const s = sandboxes.get(m.id);
  if (!s?.ready || !s.child?.connected) return Promise.reject(new Error("плъгинът не работи в момента"));
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      s.runs.delete(id);
      reject(new Error(`плъгинът не отговори за ${Math.round(timeoutMs / 1000)} сек. — спрян`));
      s.lastError = "таймаут";
      s.child.kill();
      s.restarts = s.restarts.filter((t) => Date.now() - t < 3600e3);
      if (s.restarts.length < 3) {
        s.restarts.push(Date.now());
        startSandbox(m, deps).catch((err) => log("warn", "plugins", `Рестарт на „${m.name}“: ${err.message}`));
      } else log("warn", "plugins", `Плъгин „${m.name}“ остава спрян: 3 рестарта за час`);
    }, timeoutMs);
    s.runs.set(id, { resolve, reject, timer });
    s.child.send({ t: "run", id, capId, params, mission });
  });
}
export function stopSandbox(id) {
  const s = sandboxes.get(id);
  if (!s?.child) return;
  s.stopping = true;
  s.child.kill();
  s.ready = false;
}
export const stopAllSandboxes = () => [...sandboxes.keys()].forEach(stopSandbox);
