// REST routes: Business Hub (/api/business/…), Business Launch Engine (…/validation/…) and Lead Intelligence
// (/api/prospects/…). Owner-only like every /api route; budgets change only here.
import { bus } from "./bus.js";
import { db } from "./core/db.js";
import { TYPES, STATUSES, CATEGORIES, listBusinesses, getBusiness, createBusiness, updateBusiness, recordMoney, deleteMoney, businessFinance, businessTrend, postRecurring, seedBusinesses } from "./business/hub.js";
import { STAGES, EVIDENCE, startValidation, advanceValidation, addEvidence, setFeasibility, completeStage } from "./business/validate.js";
import { listProspects, getProspect, discoverProspects, analyzeProspect, draftProposal, prospectToCrm, setProspectStatus, deleteProspect, prospectStats } from "./leads/intel.js";
import { listMissions } from "./commander.js";
import { createMessage, sendMessage } from "./comms/engine.js";
import { listAgents } from "./core/agent-factory.js";
import { registerJob, ensureSchedule } from "./core/queue.js";

registerJob("business.recurring", () => postRecurring(), { engine: "core" });

export function mountBusinessApi(api, broadcast) {
  seedBusinesses();
  ensureSchedule({ id: "sys:business-recurring", label: "Business Hub: повтарящи се приходи и разходи", engine: "core", jobType: "business.recurring", kind: "interval", everyMin: 360, enabled: true, system: true });
  let t;
  const ping = () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "business" }), 300);
  };
  bus.on("business.changed", ping);
  bus.on("prospects.changed", ping);

  const summary = (b) => {
    const f = businessFinance(b.id);
    const v = b.validation;
    const cur = v?.stages?.find((s) => !["done", "skipped"].includes(s.status));
    return { ...b, events: b.events.slice(-30), finance: { month: f.month, actual: f.actual, forecast: f.forecast, simulated: f.simulated }, validationStatus: v ? { status: v.status, stage: cur ? { key: cur.key, label: cur.label, status: cur.status } : null, done: v.stages.filter((s) => s.status === "done").length, total: v.stages.length } : null, prospects: prospectStats(b.id), missions: listMissions(200).filter((m) => m.data.businessId === b.id && !["done", "cancelled", "failed"].includes(m.status)).length };
  };
  api.get("/business", (req, res) => res.json({ list: listBusinesses({ includeArchived: req.query.all === "1" }).map(summary), types: TYPES, statuses: STATUSES, categories: Object.fromEntries(Object.entries(CATEGORIES).map(([k, v]) => [k, v.label])), evidence: EVIDENCE, stages: STAGES.map(({ key, label, kind }) => ({ key, label, kind })) }));
  api.post("/business", (req, res) => res.json(createBusiness(req.body || {}, "ти")));
  api.get("/business/:id", (req, res) => {
    const b = getBusiness(req.params.id);
    if (!b) return res.status(404).json({ error: "Няма такъв бизнес." });
    res.json({
      ...summary(b),
      events: b.events.slice(-80),
      financeDetail: businessFinance(b.id, req.query.month || undefined),
      trend: businessTrend(b.id),
      missionList: listMissions(200).filter((m) => m.data.businessId === b.id).map((m) => ({ id: m.id, title: m.title, status: m.status, budget: m.data.budget })),
      research: db.prepare("SELECT id, objective, status, created_at FROM research WHERE business_id = ? ORDER BY created_at DESC LIMIT 20").all(b.id),
      agentList: listAgents().filter((a) => a.businessId === b.id || b.agents.includes(a.id)).map((a) => ({ id: a.id, name: a.name, autonomy: a.autonomy, enabled: a.enabled })),
    });
  });
  api.patch("/business/:id", (req, res) => res.json(updateBusiness(req.params.id, req.body || {}, "ти")));
  api.post("/business/:id/money", (req, res) => {
    const b = req.body || {};
    res.json({ id: recordMoney(req.params.id, { direction: b.direction, category: b.category, amountEur: Number(b.amountEur), nature: b.nature || "actual", note: b.note || "", source: "ти", day: b.day || null }) });
  });
  api.delete("/business/money/:mid", (req, res) => {
    deleteMoney(req.params.mid);
    bus.emit("business.changed");
    res.json({ ok: true });
  });
  // ── Business Launch Engine ──
  api.post("/business/:id/validation/start", async (req, res) => res.json(await startValidation(req.params.id, { idea: req.body?.idea, market: req.body?.market }, "ти")));
  api.post("/business/:id/validation/advance", async (req, res) => res.json(await advanceValidation(req.params.id)));
  api.post("/business/:id/validation/evidence", async (req, res) => res.json(await addEvidence(req.params.id, req.body || {}, "ти")));
  api.post("/business/:id/validation/feasibility", async (req, res) => {
    const b = req.body || {};
    res.json(await setFeasibility(req.params.id, Object.fromEntries(["priceEur", "customersPerMonth", "variableCostPerCustomerEur", "fixedCostsPerMonthEur", "setupCostEur"].map((k) => [k, Number(b[k] || 0)])), "ти"));
  });
  api.post("/business/:id/validation/stage/:key", async (req, res) => res.json(await completeStage(req.params.id, req.params.key, { skip: Boolean(req.body?.skip), note: req.body?.note || "" }, "ти")));
  // ── Lead Intelligence ──
  api.get("/prospects", (req, res) => res.json({ list: listProspects({ businessId: req.query.businessId || null, status: req.query.status || null }), stats: prospectStats(req.query.businessId || null) }));
  api.get("/prospects/:id", (req, res) => {
    const p = getProspect(req.params.id);
    if (!p) return res.status(404).json({ error: "Няма такава фирма." });
    res.json(p);
  });
  api.post("/prospects/discover", async (req, res) => {
    const b = req.body || {};
    res.json(await discoverProspects({ businessId: b.businessId || null, industry: b.industry, city: b.city || "", country: b.country || "България", keywords: b.keywords || "", count: Math.max(1, Math.min(25, Number(b.count) || 10)), by: "ти" }));
  });
  api.post("/prospects/:id/analyze", async (req, res) => res.json(await analyzeProspect(req.params.id)));
  api.post("/prospects/:id/proposal", async (req, res) => res.json(await draftProposal(req.params.id)));
  api.post("/prospects/:id/crm", (req, res) => res.json(prospectToCrm(req.params.id, "ти")));
  // YOU send the proposal (your click in the dashboard is the approval); once per company, never to an opted-out address
  api.post("/prospects/:id/send", async (req, res) => {
    const p = getProspect(req.params.id);
    if (!p?.proposal) return res.status(400).json({ error: "Няма чернова на предложение." });
    const to = String(req.body?.to || "").trim();
    if (!(p.analysis?.contacts || []).some((c) => c.type === "email" && c.value === to.toLowerCase())) return res.status(400).json({ error: "Изпраща се само до публичен фирмен имейл от сайта на фирмата." });
    const m = createMessage({ kind: "proposal", to, subject: req.body?.subject || p.proposal.subject, body: req.body?.body || p.proposal.body, idemKey: `proposal:${p.id}`, related: { prospectId: p.id }, approvedBy: "ти", fromName: getBusiness(p.business_id)?.name || "NEXORA" });
    const sent = await sendMessage(m.id);
    if (sent.status === "sent") {
      db.prepare("UPDATE prospects SET proposal = ?, updated_at = ? WHERE id = ?").run(JSON.stringify({ ...p.proposal, status: "sent", sentAt: sent.sent_at, to }), Date.now(), p.id);
      bus.emit("prospects.changed");
    }
    res.json(sent);
  });
  api.patch("/prospects/:id", (req, res) => res.json(setProspectStatus(req.params.id, req.body?.status)));
  api.delete("/prospects/:id", (req, res) => {
    deleteProspect(req.params.id);
    res.json({ ok: true });
  });
}
