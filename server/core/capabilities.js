// Capability Registry + module / plugin system.
// A capability is something a mission (or an agent) may do. Every module registers its own; the Commander and the
// planner only see capabilities of ENABLED modules, so a new business line plugs in without touching the Commander.
//   capability: id, version, module, label, doc, params (zod), output, permissions, risk, cost(params) → estimate,
//               approval ("plan" = covered by the mission approval | "always" = ask before every run), timeoutMs,
//               retry { max, backoffMin }, idempotent, reconcile?, run(ctx)
// Plugins live in /plugins/<id>/plugin.json + entry file. They are DISABLED until you enable them, and they get a
// NEXORA API limited to the permissions their manifest declares (enforced here). Note: a plugin is Node code running
// in its OWN sandboxed process (core/plugin-sandbox.js): read-only access to its own folder, no secrets, no writing,
// no programs; its files are hashed at approval and a changed plugin is not loaded until you approve it again.
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { z } from "zod";
import { kvGet, kvSet } from "./db.js";
import { ROOT_DIR } from "../config.js";
import { log } from "../bus.js";
import { audit } from "../audit.js";
import { startSandbox, runInSandbox, stopSandbox, sandboxStatus, pluginHash, approvedHashes, approvePlugin } from "./plugin-sandbox.js";

const modules = new Map(); // id → { id, name, description, builtin, permissions, health }
const caps = new Map(); // id → capability
const RISK = ["low", "medium", "high"];

export function registerModule({ id, name, description = "", builtin = true, permissions = [], health = null, version = "1.0.0" }) {
  if (!/^[a-z][a-z0-9_.-]{1,40}$/.test(id)) throw new Error(`невалидно id на модул: ${id}`);
  modules.set(id, { id, name, description, builtin, permissions, health, version });
  return modules.get(id);
}

export function registerCapability(c) {
  if (!/^[a-z][a-z0-9_.-]{1,60}$/.test(c.id)) throw new Error(`невалидно id на способност: ${c.id}`);
  if (!modules.has(c.module)) throw new Error(`способност ${c.id}: непознат модул ${c.module}`);
  if (caps.has(c.id) && caps.get(c.id).module !== c.module) throw new Error(`способност ${c.id} вече е регистрирана от ${caps.get(c.id).module}`);
  if (!(c.params instanceof z.ZodType)) throw new Error(`способност ${c.id}: params трябва да е zod схема`);
  if (typeof c.run !== "function") throw new Error(`способност ${c.id}: липсва run`);
  caps.set(c.id, {
    version: "1.0.0", label: c.id, doc: "", output: "текст", permissions: [], risk: "low", approval: "plan",
    timeoutMs: 120_000, retry: { max: 3, backoffMin: 15 }, idempotent: true, cost: () => ({}), reconcile: null,
    ...c,
  });
  if (!RISK.includes(caps.get(c.id).risk)) throw new Error(`способност ${c.id}: риск ${c.risk}`);
  return caps.get(c.id);
}

const state = () => kvGet("modules.state", {});
export const moduleEnabled = (id) => {
  const m = modules.get(id);
  if (!m) return false;
  const s = state()[id];
  return s ? Boolean(s.enabled) : m.builtin; // built-in modules on by default, plugins off until you enable them
};
export function setModuleEnabled(id, enabled, by = "ти") {
  const m = modules.get(id) || pluginManifests().find((p) => p.id === id);
  if (!m) throw new Error("Няма такъв модул.");
  const manifest = pluginManifests().find((p) => p.id === id && !p.error);
  // enabling a plugin = approving THESE files; disabling stops its process at once
  if (manifest && enabled) approvePlugin(id, manifest.dir, by);
  if (manifest && !enabled) {
    stopSandbox(id);
    modules.delete(id);
    for (const [cid, c] of caps) if (c.module === id) caps.delete(cid);
  }
  kvSet("modules.state", { ...state(), [id]: { enabled: Boolean(enabled), at: Date.now(), by } });
  audit(enabled ? "warn" : "info", "modules", `${enabled ? "Разрешен" : "Изключен"} модул „${m.name || id}“${m.builtin === false || !modules.has(id) ? " (плъгин)" : ""} от ${by}`);
  return { id, enabled: Boolean(enabled), loadNeeded: !modules.has(id) && enabled };
}

export const getCapability = (id) => {
  const c = caps.get(id);
  return c && moduleEnabled(c.module) ? c : null;
};
export const listCapabilities = ({ all = false } = {}) => [...caps.values()].filter((c) => all || moduleEnabled(c.module));
/** The catalogue the planner sees: only enabled modules, with what each step needs and risks. */
export function capabilityCatalog() {
  return Object.fromEntries(listCapabilities().map((c) => [c.id, { label: c.label, doc: c.doc, risk: c.risk, approval: c.approval, module: c.module }]));
}
export function listModules() {
  return [...modules.values()].map((m) => ({ ...m, health: undefined, enabled: moduleEnabled(m.id), capabilities: [...caps.values()].filter((c) => c.module === m.id).map((c) => ({ id: c.id, version: c.version, label: c.label, risk: c.risk, approval: c.approval, permissions: c.permissions })) }));
}
export async function moduleHealth() {
  const out = {};
  for (const m of modules.values()) {
    if (!m.health || !moduleEnabled(m.id)) continue;
    try {
      out[m.id] = await m.health();
    } catch (err) {
      out[m.id] = { ok: false, detail: err.message };
    }
  }
  return out;
}

// ── plugins ──────────────────────────────────────────────────
const PLUGIN_DIR = () => process.env.NEXORA_PLUGIN_DIR || path.join(ROOT_DIR, "plugins");
const Manifest = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_-]{1,40}$/),
  name: z.string().max(80),
  version: z.string().max(20),
  description: z.string().max(400).default(""),
  // a file INSIDE the plugin folder: no "..", no absolute path (checked again after resolving)
  entry: z.string().regex(/^(?!.*\.\.)(?![\\/])[\w./-]+\.m?js$/).default("index.js"),
  // what the plugin may use THROUGH NEXORA: "tasks", "notify", "ai", "storage", "action:<autopilot action id>"
  permissions: z.array(z.string().regex(/^(tasks|notify|ai|storage|action:[a-z0-9_.]+)$/)).max(20).default([]),
});
export function pluginManifests() {
  const dir = PLUGIN_DIR();
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true }).filter((x) => x.isDirectory())) {
    try {
      const m = Manifest.parse(JSON.parse(fs.readFileSync(path.join(dir, d.name, "plugin.json"), "utf8")));
      if (m.id !== d.name) throw new Error("id ≠ името на папката");
      const entry = path.resolve(dir, d.name, m.entry);
      if (!entry.startsWith(path.resolve(dir, d.name) + path.sep)) throw new Error("entry сочи извън папката на плъгина");
      if (!fs.existsSync(entry)) throw new Error(`липсва ${m.entry}`);
      out.push({ ...m, dir: path.join(dir, d.name), enabled: Boolean(state()[m.id]?.enabled), loaded: modules.has(m.id), sandbox: sandboxStatus()[m.id] || null, loadError: pluginErrors.get(m.id) || null });
    } catch (err) {
      out.push({ id: d.name, name: d.name, error: `невалиден plugin.json: ${err.message}`, enabled: false, loaded: false });
    }
  }
  return out;
}

let pluginDeps = null;
/**
 * Load the plugins you enabled — each in its own SANDBOXED process (core/plugin-sandbox.js). A plugin whose files
 * changed since you enabled it is not loaded. deps: { addTask, notify, aiText, requestAction }.
 */
export async function loadPlugins(deps) {
  pluginDeps = deps;
  const loaded = [];
  const approved = approvedHashes();
  for (const m of pluginManifests().filter((p) => p.enabled && !p.error && !p.loaded)) {
    try {
      const hash = pluginHash(m.dir);
      if (!approved[m.id]) throw new Error("няма запис за одобрение — изключи и разреши плъгина отново");
      if (approved[m.id].hash !== hash) throw new Error("файловете са променени след одобрението — прегледай ги и разреши плъгина отново");
      const { caps: metas } = await startSandbox(m, deps); // the process first: the module appears only when its capabilities are known
      registerModule({ id: m.id, name: m.name, description: m.description, builtin: false, permissions: m.permissions, version: m.version, health: async () => ({ ok: Boolean(sandboxStatus()[m.id]?.ready), detail: sandboxStatus()[m.id]?.ready ? "работи в изолиран процес" : sandboxStatus()[m.id]?.lastError || "не работи" }) });
      for (const c of metas) {
        // a capability may only claim permissions the manifest declared — anything else is refused, not dropped
        const extra = (c.permissions || []).filter((p) => !m.permissions.includes(p));
        if (extra.length) throw new Error(`способност „${c.id}“ иска ${extra.join(", ")}, което не е в plugin.json`);
        if (!/^[a-z][a-z0-9_-]{0,40}$/.test(String(c.id))) throw new Error(`невалидно id на способност: ${c.id}`);
        registerCapability({
          id: `${m.id}.${c.id}`, module: m.id, version: c.version || "1.0.0", label: String(c.label || c.id).slice(0, 80), doc: String(c.doc || "").slice(0, 400), output: String(c.output || "").slice(0, 80),
          permissions: c.permissions || [], risk: ["low", "medium", "high"].includes(c.risk) ? c.risk : "medium", approval: c.approval, timeoutMs: c.timeoutMs,
          params: z.record(z.string(), z.any()), // the plugin validates its own params inside the sandbox
          run: async (mission, st) => runInSandbox(m, deps, c.id, st.params || {}, { id: mission?.id, title: mission?.title, goal: mission?.goal }, c.timeoutMs || 30000),
        });
      }
      loaded.push(m.id);
      log("ok", "plugins", `Плъгин „${m.name}“ v${m.version} работи в изолиран процес (права: ${m.permissions.join(", ") || "няма"})`);
    } catch (err) {
      stopSandbox(m.id);
      modules.delete(m.id);
      for (const [id, c] of caps) if (c.module === m.id) caps.delete(id);
      pluginErrors.set(m.id, err.message);
      log("warn", "plugins", `Плъгин „${m.name}“ не се зареди: ${err.message}`);
    }
  }
  return loaded;
}
const pluginErrors = new Map();
export const pluginError = (id) => pluginErrors.get(id) || null;
/** Load newly enabled plugins without restarting NEXORA. */
export async function reloadPlugins() {
  if (!pluginDeps) throw new Error("плъгините още не са инициализирани");
  return loadPlugins(pluginDeps);
}
/** Run a plugin capability once by hand (owner's test), outside any mission. */
export async function testPluginCapability(capId, params) {
  const c = getCapability(capId);
  const m = c && modules.get(c.module);
  if (!c || !m || m.builtin) throw new Error("Пробно се пускат само способности на плъгини.");
  return c.run({ id: "test", title: "Пробно пускане", goal: "тест от Модули" }, { params });
}
