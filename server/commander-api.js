// Business Commander: planning (AI or templates), REST routes, and the proposal Jarvis can make from a chat.
import { z } from "zod";
import { bus, log } from "./bus.js";
import { aiEnabled } from "./config.js";
import { budgetLeft } from "./core/policy.js";
import { enqueue } from "./core/queue.js";
import { planMissionAi } from "./ai.js";
import { cjStatus } from "./commerce/suppliers.js";
import { listStores } from "./commerce/shopify.js";
import { connected as adsConnected } from "./ads/ops.js";
import { sourceFor } from "./trading/market-data.js";
import { discoverySettings } from "./trading/discovery.js";
import { budgetCheck, setMissionBusiness } from "./commander.js";
import { listBusinesses, CATEGORIES } from "./business/hub.js";
import { TEMPLATES, createMission, approveMission, cancelMission, pauseMission, resumeMission, setMissionBudget, storeRevision, decideRevision, listMissions, getMission, contextSnapshot, adRoom, missionKpis, evaluateCriteria, nudgeMission, capabilityCatalog } from "./commander.js";
import { aiAvailable, whyNoAi } from "./ai-gateway.js";

const ctxDeps = {
  cjConnected: () => cjStatus().connected,
  stores: () => listStores().length,
  metaConnected: () => adsConnected().includes("meta"),
  sources: () => Object.fromEntries(discoverySettings().markets.map((m) => [m.symbol, sourceFor(m.symbol)])),
  aiAvailable: () => aiAvailable(),
};
export const commanderContext = () => contextSnapshot(ctxDeps);

/** AI plan for a goal → a draft mission (nothing runs until you approve). */
export async function proposeMission({ goal, adsEur = null, days = null, title = null, businessId = null }) {
  if (!ctxDeps.aiAvailable()) throw new Error("Планирането с AI иска AI ключ и AI бюджет — или ползвай готов шаблон.");
  const g = String(goal || "").trim();
  if (g.length < 8) throw new Error("Опиши целта с поне едно изречение.");
  const context = commanderContext();
  const p = await planMissionAi({ goal: g, capabilities: capabilityCatalog(), context });
  const room = adRoom();
  const budget = { adsEur: Math.max(0, Math.min(room, Number(adsEur ?? p.adsEur) || 0)), days: Math.max(1, Math.min(180, Math.round(Number(days ?? p.days) || 14))) };
  return createMission({ goal: g, title: title || p.title, plan: { ...p, steps: p.steps.map((s) => ({ type: s.type, title: s.title, why: s.why, params: s.paramsJson, after: s.after })) }, budget, source: "AI", businessId });
}

/** AI reworks the UNFINISHED part of a mission (keeps what is done). It is a proposal: you approve it. */
export async function proposeRevision(missionOrId, instruction = "", { blocking = false } = {}) {
  const m = typeof missionOrId === "string" ? getMission(missionOrId) : missionOrId;
  if (!m || ["done", "cancelled", "failed", "draft"].includes(m.status)) throw new Error("Преработва се само одобрена, активна мисия.");
  if (!ctxDeps.aiAvailable()) throw new Error("Преработката иска AI.");
  const progress = m.plan.steps.map((s) => `${s.id} ${s.type} [${s.state}] ${s.title}${s.note ? ` — ${s.note}` : ""}`).join("\n");
  const goal = `${m.goal}\n\nWORK SO FAR (keep it, plan only what is left):\n${progress}\nOwner's answers: ${JSON.stringify(m.data.answers || {})}\nMission ad budget (fixed, do not change): ${m.data.budget.adsEur} €${instruction ? `\n\nInstruction: ${instruction}` : ""}`;
  const p = await planMissionAi({ goal, capabilities: capabilityCatalog(), context: commanderContext() });
  return storeRevision(m, { ...p, steps: p.steps.map((s) => ({ type: s.type, title: s.title, why: s.why, params: s.paramsJson, after: [] })) }, { reason: instruction || "преработка", blocking });
}

const TemplateReq = z.object({ template: z.enum(Object.keys(TEMPLATES)), fields: z.record(z.string(), z.any()).default({}), adsEur: z.number().min(0).default(0), days: z.number().int().min(1).max(180).default(14), title: z.string().max(80).optional() });

export function mountCommanderApi(api, broadcast) {
  let t;
  bus.on("mission.changed", () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "mission" }), 300);
  });
  api.get("/commander", (_req, res) =>
    res.json({
      missions: listMissions(30).map((m) => ({ ...m, kpis: missionKpis(m), criteria: evaluateCriteria(m) })),
      templates: Object.fromEntries(Object.entries(TEMPLATES).map(([k, v]) => [k, { label: v.label, fields: v.fields }])),
      caps: Object.fromEntries(Object.entries(capabilityCatalog()).map(([k, v]) => [k, v.label])),
      catalog: capabilityCatalog(),
      context: commanderContext(),
      adRoom: adRoom(),
      ai: ctxDeps.aiAvailable(),
      businesses: listBusinesses().map((b) => ({ id: b.id, name: b.name, budgets: b.budgets })),
      budgetCategories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [v.field, v.label])),
    }),
  );
  api.post("/commander/plan", async (req, res) => {
    const b = req.body || {};
    res.json(await proposeMission({ goal: b.goal, adsEur: b.adsEur ?? null, days: b.days ?? null, businessId: b.businessId || null }));
  });
  api.post("/commander/template", (req, res) => {
    const r = TemplateReq.parse(req.body || {});
    const f = r.fields;
    const fields = { keywords: Array.isArray(f.keywords) ? f.keywords : String(f.keywords || "").split(",").map((x) => x.trim()).filter(Boolean), count: Number(f.count) || undefined, symbol: f.symbol ? String(f.symbol).toUpperCase() : undefined, tf: f.tf || undefined, experiments: Number(f.experiments) || undefined };
    const plan = TEMPLATES[r.template].build(Object.fromEntries(Object.entries(fields).filter(([, v]) => v !== undefined)));
    res.json(createMission({ goal: plan.summary, title: r.title || TEMPLATES[r.template].label, plan, budget: { adsEur: Math.min(r.adsEur, adRoom()), days: r.days }, source: "шаблон", businessId: req.body?.businessId || null }));
  });
  api.post("/commander/:id/approve", (req, res) => {
    const m = approveMission(req.params.id, { removeSteps: req.body?.removeSteps || [], recurrenceDays: req.body?.recurrenceDays, by: "ти" });
    enqueue("mission.advance", { id: m.id, trigger: "user" }, { source: "одобрено", maxAttempts: 1 });
    log("ok", "core", `Мисия „${m.title}“ е одобрена`);
    res.json(m);
  });
  api.post("/commander/:id/cancel", async (req, res) => res.json(await cancelMission(req.params.id, { by: "ти", cascade: Boolean(req.body?.cascade) })));
  api.post("/commander/:id/pause", (req, res) => res.json(pauseMission(req.params.id, "ти")));
  api.post("/commander/:id/resume", (req, res) => {
    const m = resumeMission(req.params.id, "ти");
    enqueue("mission.advance", { id: m.id, trigger: "user" }, { source: "продължена", maxAttempts: 1 });
    res.json(m);
  });
  // your change of a mission's money (any category) — checked against the business and global caps
  api.put("/commander/:id/budget", (req, res) => {
    const b = req.body || {};
    const pick = Object.fromEntries(["adsEur", "days", "aiEur", "researchEur", "suppliersEur", "infrastructureEur", "softwareEur", "developmentEur", "otherEur"].filter((k) => b[k] !== undefined && b[k] !== "").map((k) => [k, Number(b[k])]));
    res.json(setMissionBudget(req.params.id, pick, "ти"));
  });
  api.put("/commander/:id/business", (req, res) => res.json(setMissionBusiness(req.params.id, req.body?.businessId || null, "ти")));
  api.get("/commander/:id/budget-check", (req, res) => {
    const m = getMission(req.params.id);
    if (!m) return res.status(404).json({ error: "Няма такава мисия." });
    res.json(budgetCheck(m.data.budget, m.data.businessId, m.id));
  });
  api.post("/commander/:id/replan", async (req, res) => res.json(await proposeRevision(req.params.id, String(req.body?.instruction || "").slice(0, 600))));
  api.post("/commander/:id/revision", (req, res) => {
    const m = decideRevision(req.params.id, Boolean(req.body?.approve), "ти");
    enqueue("mission.advance", { id: m.id, trigger: "user" }, { source: "нов план", maxAttempts: 1 });
    res.json(m);
  });
  api.post("/commander/:id/advance", (req, res) => {
    if (!getMission(req.params.id)) throw new Error("Няма такава мисия.");
    nudgeMission(req.params.id);
    res.json({ jobId: enqueue("mission.advance", { id: req.params.id, trigger: "user" }, { source: "ръчно", maxAttempts: 1 }) });
  });
}
