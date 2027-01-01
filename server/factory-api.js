// REST routes: Agent Factory (/api/factory/…) and the structured memory (/api/memory/…). Only you (the logged-in
// owner) reach these routes; agents never do — they use the memory tools with their own, narrower rights.
import { bus } from "./bus.js";
import { factoryState, createAgent, createFromTemplate, updateAgent, deleteAgent, runAgent, listRuns, rateRun, getAgent } from "./core/agent-factory.js";
import { listMemories, searchMemory, remember, updateMemory, setMemoryStatus, deleteMemory, decideProposal, memoryStats, getMemory, KINDS, OWNER } from "./core/memory.js";

export function mountFactoryApi(api, broadcast) {
  let t, u;
  bus.on("factory.changed", () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "factory" }), 300);
  });
  bus.on("memory.changed", () => {
    clearTimeout(u);
    u = setTimeout(() => broadcast({ type: "commerce.changed", what: "memory" }), 300);
  });

  // ── Agent Factory ──
  api.get("/factory", (_req, res) => res.json(factoryState()));
  api.post("/factory/agents", (req, res) => res.json(createAgent(req.body || {}, "ти")));
  api.post("/factory/templates/:id", (req, res) => res.json(createFromTemplate(req.params.id, "ти")));
  api.patch("/factory/agents/:id", (req, res) => res.json(updateAgent(req.params.id, req.body || {}, "ти")));
  api.delete("/factory/agents/:id", (req, res) => {
    deleteAgent(req.params.id, "ти");
    res.json({ ok: true });
  });
  api.post("/factory/agents/:id/run", async (req, res) => {
    if (!getAgent(req.params.id)) return res.status(404).json({ error: "Няма такъв агент." });
    res.json(await runAgent(req.params.id, { trigger: req.body?.test ? "test" : "manual", prompt: req.body?.prompt ? String(req.body.prompt).slice(0, 4000) : null }));
  });
  api.get("/factory/agents/:id/runs", (req, res) => res.json(listRuns(req.params.id, Math.min(100, Number(req.query.limit) || 30))));
  api.post("/factory/runs/:id/rate", (req, res) => res.json(rateRun(req.params.id, { score: Number(req.body?.score) || 0, comment: String(req.body?.comment || "") })));

  // ── structured memory ──
  api.get("/memory", (req, res) => {
    const q = String(req.query.q || "").trim();
    const kind = req.query.kind ? String(req.query.kind) : null;
    const status = ["active", "archived", "proposed", "rejected"].includes(req.query.status) ? req.query.status : "active";
    const items = q ? searchMemory({ query: q, kinds: kind ? [kind] : null, limit: 100, includeProposed: status === "proposed" }, OWNER) : listMemories({ kind, status, scope: req.query.scope ? String(req.query.scope) : null });
    res.json({ items, stats: memoryStats(), kinds: KINDS, proposed: listMemories({ status: "proposed", limit: 50 }) });
  });
  api.get("/memory/:id", (req, res) => {
    const m = getMemory(req.params.id);
    if (!m) return res.status(404).json({ error: "Няма такъв запис." });
    res.json(m);
  });
  api.post("/memory", (req, res) => res.json(remember({ confidence: 0.9, ...(req.body || {}) }, OWNER)));
  api.patch("/memory/:id", (req, res) => res.json(updateMemory(req.params.id, req.body || {}, OWNER)));
  api.post("/memory/:id/archive", (req, res) => res.json(setMemoryStatus(req.params.id, req.body?.restore ? "active" : "archived", OWNER)));
  api.post("/memory/:id/decide", (req, res) => {
    const m = decideProposal(req.params.id, Boolean(req.body?.approve));
    if (!m) return res.status(400).json({ error: "Това не е чакащо предложение." });
    res.json(m);
  });
  api.delete("/memory/:id", (req, res) => {
    deleteMemory(req.params.id, OWNER);
    res.json({ ok: true });
  });
}
