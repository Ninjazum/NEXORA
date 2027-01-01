// REST routes for the Web Research Engine and Deep Research (Jarvis › Проучвания).
import { bus } from "./bus.js";
import { webStatus, webHistory, setResearchSettings, webSearch } from "./research/web.js";
import { startResearch, cancelResearch, getResearch, listResearch, reportMarkdown, DEPTH } from "./research/deep.js";
import { pushFeed } from "./agents.js";

export function mountResearchApi(api, broadcast) {
  let t;
  bus.on("research.changed", () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "research" }), 400);
  });
  bus.on("research.done", ({ title, by }) => pushFeed({ dept: "intel", from: "Deep Research", to: by === "ти" ? "Ти" : by, text: `Проучването „${title}“ е готово — Jarvis › Проучвания` }));

  api.get("/research", (_req, res) =>
    res.json({
      list: listResearch(40).map((r) => ({ id: r.id, objective: r.objective, depth: r.depth, status: r.status, phase: r.state.phase, round: r.state.round, questions: r.state.questions.length, searched: r.state.searched.length, pages: r.state.pages.filter((p) => p.ok).length, findings: r.state.findings.length, dropped: r.state.dropped, by: r.by, created_at: r.created_at, finished_at: r.finished_at, title: r.report?.title ?? null, confidence: r.report?.confidence ?? null, last: r.state.log.at(-1)?.text ?? null })),
      status: webStatus(),
      depth: DEPTH,
      history: webHistory(30),
    }),
  );
  api.post("/research", (req, res) => res.json(startResearch({ objective: req.body?.objective, depth: req.body?.depth || "standard", by: "ти" })));
  api.put("/research/settings", (req, res) => res.json(setResearchSettings(req.body || {})));
  api.post("/research/search", async (req, res) => res.json(await webSearch(String(req.body?.query || ""), { count: 8 })));
  api.get("/research/:id", (req, res) => {
    const r = getResearch(req.params.id);
    if (!r) return res.status(404).json({ error: "Няма такова проучване." });
    const { texts, candidates, ...state } = r.state;
    res.json({ ...r, state: { ...state, candidates: candidates.length } });
  });
  api.get("/research/:id/report.md", (req, res) => {
    const r = getResearch(req.params.id);
    if (!r) return res.status(404).json({ error: "Няма такова проучване." });
    res.type("text/markdown; charset=utf-8").send(reportMarkdown(r));
  });
  api.post("/research/:id/cancel", (req, res) => res.json(cancelResearch(req.params.id, "ти")));
}
