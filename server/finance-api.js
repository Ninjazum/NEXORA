// REST routes for the Skill System and Financial Intelligence (owner only).
import fs from "node:fs";
import path from "node:path";
import { bus } from "./bus.js";
import { importPacks, listSkills, getSkill, setSkill, enablePack, listScripts, approveScript, revokeScript, CONSUMERS } from "./skills/registry.js";
import { COMMANDS, startCommand, getReport, listReports, watchlist, DISCLAIMER } from "./finance/engine.js";
import { AGENTS } from "./finance/analyzers.js";
import { DIMENSIONS, SUB_LABEL, GRADES } from "./finance/score.js";
import { REPORT_DIR, pythonStatus } from "./finance/report.js";

let py = null;
const pyStatus = () => (py && Date.now() - py.at < 10 * 60e3 ? py.v : (py = { at: Date.now(), v: pythonStatus() }).v);

export function mountFinanceApi(api, broadcast) {
  // import / re-check the skill packs at start: nothing runs; a changed enabled skill is switched off until reviewed
  try {
    importPacks({ by: "старт" });
  } catch (err) {
    console.warn("skills:", err.message);
  }
  let t;
  const ping = () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "finance" }), 300);
  };
  bus.on("skills.changed", ping);
  bus.on("finance.changed", ping);
  // ── skills ──
  api.get("/skills", (req, res) => res.json({ skills: listSkills({ q: req.query.q || "", pack: req.query.pack || null }), scripts: listScripts(), consumers: CONSUMERS }));
  api.post("/skills/import", (_req, res) => res.json(importPacks({ by: "ти" })));
  api.get("/skills/:id", (req, res) => {
    const s = getSkill(req.params.id);
    if (!s) return res.status(404).json({ error: "Няма такъв skill." });
    res.json(s);
  });
  api.put("/skills/:id", (req, res) => res.json(setSkill(req.params.id, { enabled: req.body?.enabled, allowed: req.body?.allowed }, "ти")));
  api.post("/skills/pack/:pack/enable", (req, res) => res.json({ enabled: enablePack(req.params.pack, String(req.body?.consumer || "finance"), "ти") }));
  api.post("/skills/scripts/:id/approve", (req, res) => res.json(approveScript(req.params.id, "ти")));
  api.post("/skills/scripts/:id/revoke", (req, res) => res.json(revokeScript(req.params.id, "ти")));
  // ── financial intelligence ──
  api.get("/finance-intel", (_req, res) =>
    res.json({ commands: COMMANDS, agents: AGENTS, dimensions: DIMENSIONS, subLabels: SUB_LABEL, grades: GRADES, watchlists: { trade: watchlist("trade"), crypto: watchlist("crypto") }, reports: listReports(30), python: pyStatus(), scripts: listScripts(), skillsForFinance: listSkills().filter((s) => s.enabled && s.allowed.includes("finance")).length, disclaimer: DISCLAIMER }),
  );
  api.post("/finance-intel/run", (req, res) => res.json(startCommand(String(req.body?.pack || ""), String(req.body?.command || ""), req.body?.args || {}, "ти")));
  api.get("/finance-intel/reports/:id", (req, res) => {
    const r = getReport(req.params.id);
    if (!r) return res.status(404).json({ error: "Няма такъв доклад." });
    res.json(r);
  });
  api.get("/finance/files/:name", (req, res) => {
    const name = String(req.params.name);
    if (!/^[a-zA-Z0-9-]{1,40}\.(html|pdf)$/.test(name)) return res.status(400).json({ error: "Невалидно име." });
    const p = path.join(REPORT_DIR(), name);
    if (!fs.existsSync(p)) return res.status(404).json({ error: "Няма такъв файл." });
    res.setHeader("content-type", name.endsWith(".pdf") ? "application/pdf" : "text/html; charset=utf-8");
    // the HTML report is our own page, but it shows text from the internet: no scripts may run in it
    if (name.endsWith(".html")) res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    res.send(fs.readFileSync(p));
  });
}
