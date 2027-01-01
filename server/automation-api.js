// REST routes for the Automation Builder (owner) and its webhook trigger (public, secret in the URL).
import crypto from "node:crypto";
import express from "express";
import { bus, log } from "./bus.js";
import { STEP_TYPES, EVENTS, validateDefinition, getWorkflow, listWorkflows, workflowVersions, saveWorkflow, setWorkflowStatus, deleteWorkflow, startRun, cancelRun, getRun, listRuns, proposeWorkflow } from "./automation/engine.js";
import { db } from "./core/db.js";

export function mountAutomationApi(app, api, broadcast) {
  let t;
  bus.on("workflow.changed", () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "automation" }), 300);
  });
  // webhook trigger: POST /api/hooks/wf/<id>/<secret> — starts a run of an ACTIVE workflow; Idempotency-Key header or
  // the body's hash makes a retried delivery one run
  app.post("/api/hooks/wf/:id/:secret", express.json({ limit: "100kb" }), (req, res) => {
    const w = getWorkflow(req.params.id);
    const ok = w && w.hook_secret.length === req.params.secret.length && crypto.timingSafeEqual(Buffer.from(w.hook_secret), Buffer.from(req.params.secret));
    if (!ok) return res.status(404).json({ error: "няма такъв процес" });
    if (w.definition.trigger.type !== "webhook" || w.status !== "active") return res.status(409).json({ error: "процесът не приема webhook в момента" });
    try {
      const key = String(req.headers["idempotency-key"] || crypto.createHash("sha256").update(JSON.stringify(req.body || {})).digest("hex")).slice(0, 120);
      const r = startRun(w.id, { trigger: "webhook", input: req.body || {}, idemKey: `hook:${key}`, by: "webhook" });
      res.status(r.duplicate ? 200 : 202).json({ ok: true, run: r.id, duplicate: Boolean(r.duplicate) });
    } catch (err) {
      log("warn", "automation", `webhook ${w.name}: ${err.message}`);
      res.status(400).json({ error: err.message });
    }
  });

  api.get("/automations", (_req, res) =>
    res.json({
      list: listWorkflows().map((w) => ({ ...w, hook_secret: undefined, validation: validateDefinition(w.definition), runs: listRuns(w.id, 5).map(({ ctx, steps, ...r }) => r) })),
      stepTypes: STEP_TYPES,
      events: EVENTS,
    }),
  );
  api.get("/automations/:id", (req, res) => {
    const w = getWorkflow(req.params.id);
    if (!w) return res.status(404).json({ error: "Няма такъв процес." });
    res.json({ ...w, hookUrl: `/api/hooks/wf/${w.id}/${w.hook_secret}`, hook_secret: undefined, validation: validateDefinition(w.definition), versions: workflowVersions(w.id), runs: listRuns(w.id, 30) });
  });
  api.get("/automations/:id/versions/:v", (req, res) => {
    const row = db.prepare("SELECT * FROM workflow_versions WHERE workflow_id = ? AND version = ?").get(req.params.id, Number(req.params.v));
    if (!row) return res.status(404).json({ error: "Няма такава версия." });
    res.json({ ...row, definition: JSON.parse(row.definition) });
  });
  api.post("/automations/validate", (req, res) => res.json(validateDefinition(req.body?.definition)));
  api.post("/automations", (req, res) => res.json(saveWorkflow({ name: req.body?.name, businessId: req.body?.businessId || null, definition: req.body?.definition }, "ти")));
  api.put("/automations/:id", (req, res) => res.json(saveWorkflow({ id: req.params.id, name: req.body?.name, businessId: req.body?.businessId, definition: req.body?.definition }, "ти")));
  api.post("/automations/:id/status", (req, res) => res.json(setWorkflowStatus(req.params.id, req.body?.status, "ти")));
  api.post("/automations/:id/test", (req, res) => res.json(startRun(req.params.id, { trigger: "тест", input: req.body?.input || {}, dry: true, by: "ти" })));
  api.post("/automations/:id/run", (req, res) => res.json(startRun(req.params.id, { trigger: "ръчно", input: req.body?.input || {}, by: "ти" })));
  api.post("/automations/propose", async (req, res) => res.json(await proposeWorkflow(String(req.body?.description || ""), "AI (по твое описание)")));
  api.get("/automations/runs/:id", (req, res) => res.json(getRun(req.params.id)));
  api.post("/automations/runs/:id/cancel", (req, res) => res.json(cancelRun(req.params.id, "ти")));
  api.delete("/automations/:id", (req, res) => {
    deleteWorkflow(req.params.id);
    res.json({ ok: true });
  });
}
