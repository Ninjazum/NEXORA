// Runs ONE plugin inside a sandboxed child process (started by plugin-sandbox.js with Node's permission model):
// it can read only its own folder (+ zod), cannot write files, start programs or threads, and has no NEXORA secrets in
// its environment. Everything it does through NEXORA is a message to the parent, which checks the plugin's declared
// permissions and rate limits. All API calls here are async.
const cfg = JSON.parse(process.env.NEXORA_PLUGIN || "{}");
process.on("disconnect", () => process.exit(0)); // NEXORA stopped → the plugin stops too
let seq = 0;
const pending = new Map();
const caps = new Map();
const rpc = (method, args) =>
  new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    process.send({ t: "rpc", id, method, args });
  });
process.on("message", async (m) => {
  if (m.t === "rpc-result") {
    const p = pending.get(m.id);
    if (!p) return;
    pending.delete(m.id);
    return m.error ? p.reject(new Error(m.error)) : p.resolve(m.result);
  }
  if (m.t === "run") {
    const cap = caps.get(m.capId);
    try {
      if (!cap) throw new Error("няма такава способност");
      const params = cap.params?.parse ? cap.params.parse(m.params ?? {}) : m.params;
      const r = await cap.run(m.mission || {}, { params });
      process.send({ t: "run-result", id: m.id, result: JSON.parse(JSON.stringify(r ?? null)) });
    } catch (err) {
      process.send({ t: "run-result", id: m.id, error: String(err?.issues ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : err?.message || err).slice(0, 500) });
    }
  }
});
try {
  const { z } = await import(cfg.zod);
  const api = {
    z,
    log: (text) => rpc("log", [String(text).slice(0, 300)]),
    addTask: (t) => rpc("addTask", [t]),
    notify: (title, text) => rpc("notify", [String(title), String(text)]),
    aiText: (prompt) => rpc("aiText", [String(prompt).slice(0, 8000)]),
    requestAction: (id, payload, opts = {}) => rpc("requestAction", [id, payload, opts]),
    storage: { get: (k, d = null) => rpc("storage.get", [String(k), d]), set: (k, v) => rpc("storage.set", [String(k), v]) },
    registerCapability: (c) => {
      caps.set(c.id, c);
      process.send({ t: "cap", cap: { id: c.id, version: c.version, label: c.label, doc: c.doc, output: c.output, permissions: c.permissions || [], risk: c.risk || "low", approval: c.approval === "always" ? "always" : "plan", timeoutMs: Math.min(Number(c.timeoutMs) || 30000, 300000) } });
    },
  };
  const mod = await import(cfg.entry);
  if (typeof mod.register !== "function") throw new Error("няма export function register(api)");
  await mod.register(api);
  process.send({ t: "ready" });
} catch (err) {
  process.send({ t: "fatal", error: String(err?.message || err).slice(0, 500) });
  setTimeout(() => process.exit(1), 50);
}
