// REST routes for Phase 2: Strategy Lab, Strategy Runner, Scanner, Calendar, reconciliation.
import { bus, log } from "./bus.js";
import { aiEnabled } from "./config.js";
import { generateStrategy } from "./ai.js";
import { enqueue, getJob, listJobs } from "./core/queue.js";
import { budgetLeft, requestAction } from "./core/policy.js";
import { listStrategies, getStrategy, saveStrategy, listDatasets } from "./trading/backtest.js";
import { getCriteria, setCriteria, strategyFromAi, RESEARCH_BARS } from "./trading/lab.js";
import { deployStrategy, pauseDeployment, retireStrategy, approveStrategy, deployments, forwardStats, lastReconcile, reconcile, lastScan, scanMarkets } from "./trading/runner.js";
import { calendarState, refreshCalendar } from "./trading/calendar.js";
import { sourceFor } from "./trading/market-data.js";
import { getRiskConfig } from "./trading/risk.js";
import { costModel, setCosts } from "./trading/costs.js";
import { watchState, setWatchSettings, ackAlerts } from "./trading/watch.js";
import { portfolioSettings, setPortfolioSettings, portfolioReport } from "./trading/portfolio.js";
import { qualityReports, quoteStates } from "./trading/data-quality.js";
import { discoverySettings, setDiscoverySettings, listRuns, leaderboard, counters, discoveryProgress, requiredT, listVaults, resetVault } from "./trading/discovery.js";
import { aiAvailable, whyNoAi } from "./ai-gateway.js";

export function mountTradingLabApi(api, broadcast) {
  let t;
  bus.on("runner.changed", () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "runner.changed" }), 300);
  });

  const view = (s) => ({ ...s, forward: s.deployment ? forwardStats(s) : null });

  api.get("/lab", (_req, res) =>
    res.json({
      strategies: listStrategies().map(view),
      criteria: getCriteria(),
      researchBars: RESEARCH_BARS,
      datasets: listDatasets(),
      symbols: getRiskConfig().allowedSymbols.map((s) => ({ symbol: s, source: sourceFor(s), costs: costModel(s) })),
      jobs: listJobs(80).filter((j) => j.type === "lab.validate").slice(0, 10),
      aiEnabled: aiEnabled(),
    }),
  );
  api.put("/lab/criteria", (req, res) => res.json(setCriteria(req.body)));
  /** Your broker's costs for a market; an empty body restores the defaults. */
  api.put("/lab/costs/:symbol", (req, res) => res.json(setCosts(String(req.params.symbol).toUpperCase(), req.body?.perSideBps == null ? null : req.body)));

  /** Validation is heavy → runs as a persistent background job; progress via the job record. */
  api.post("/lab/strategies/:id/validate", (req, res) => {
    const s = getStrategy(req.params.id);
    if (!s) throw new Error("Няма такава стратегия.");
    const src = req.body.datasetId ? { datasetId: String(req.body.datasetId) } : { symbol: String(req.body.symbol || "").toUpperCase(), tf: String(req.body.tf || "1h"), bars: Number(req.body.bars) || undefined };
    if (!src.datasetId && !sourceFor(src.symbol)) throw new Error(`Няма данни за ${src.symbol}: свържи MT5 (EA v1.1) или избери крипто символ / качен CSV.`);
    const jobId = enqueue("lab.validate", { strategyId: s.id, src }, { source: `Lab · ${s.name}`, maxAttempts: 1 });
    res.json({ jobId });
  });
  api.get("/lab/jobs/:id", (req, res) => res.json(getJob(req.params.id)));

  api.post("/lab/generate", async (req, res) => {
    if (!aiEnabled()) throw new Error("AI ядрото е офлайн: добави ANTHROPIC_API_KEY в .env.");
    if (!aiAvailable()) throw new Error(`AI не е наличен: ${whyNoAi()}.`);
    const { market = "BTCUSD", tf = "1h", style = "trend following", notes = "" } = req.body || {};
    const gen = await generateStrategy({ market, tf, style, notes: String(notes).slice(0, 500), avoid: listStrategies().map((s) => s.name) });
    const s = strategyFromAi({ ...gen, riskPct: 0.5, costR: 0.05 });
    const saved = saveStrategy({ ...s, name: `AI · ${s.name}`.slice(0, 60), description: `${gen.description} ${gen.rationale}`.slice(0, 400) }, null, { note: `генерирана от AI за ${market} ${tf} (${style})`, source: "AI" });
    log("ai", "backtest", `AI генерира стратегия „${saved.name}“ — следва валидиране в Lab`);
    res.json(saved);
  });

  // ── runner ──
  api.get("/runner", (_req, res) => res.json({ deployments: deployments().map(view), reconcile: lastReconcile(), scan: lastScan(), jobs: listJobs(120).filter((j) => ["trading.runner", "trading.reconcile", "trading.scan"].includes(j.type)).slice(0, 15) }));
  api.post("/runner/:id/deploy", (req, res) => res.json(view(deployStrategy(req.params.id, req.body || {}))));
  api.post("/runner/:id/pause", (req, res) => {
    pauseDeployment(req.params.id, req.body.paused !== false);
    res.json({ ok: true });
  });
  api.post("/runner/:id/retire", (req, res) => {
    retireStrategy(req.params.id);
    res.json({ ok: true });
  });
  api.post("/runner/:id/approve", (req, res) => res.json(view(approveStrategy(req.params.id))));
  api.post("/runner/run-now", (_req, res) => res.json({ jobId: enqueue("trading.runner", {}, { source: "ръчно" }) }));
  api.post("/runner/reconcile", (_req, res) => res.json(reconcile()));
  api.post("/scanner/run", async (req, res) => res.json(await scanMarkets({ symbols: req.body?.symbols || null })));

  // ── Strategy Discovery ──
  // ── Portfolio Manager & data quality ──
  api.get("/portfolio", (_req, res) => res.json({ settings: portfolioSettings(), report: portfolioReport(), quality: qualityReports(), quotes: quoteStates(), dataGuard: getRiskConfig().dataGuard }));
  api.put("/portfolio/settings", (req, res) => res.json(setPortfolioSettings(req.body || {})));
  api.post("/portfolio/run", (_req, res) => res.json({ jobId: enqueue("trading.portfolio", { trigger: "user" }, { source: "ръчно", maxAttempts: 1 }) }));

  // ── Nexora Market Watch ──
  bus.on("watch.alert", (m) => broadcast({ type: "watch.alert", ...m }));
  bus.on("watch.brief", (m) => broadcast({ type: "watch.brief", ...m }));
  let tw;
  bus.on("watch.changed", () => {
    clearTimeout(tw);
    tw = setTimeout(() => broadcast({ type: "watch.changed" }), 300);
  });
  api.get("/watch", (_req, res) => res.json({ ...watchState(), aiEnabled: aiEnabled(), aiBudgetLeft: +budgetLeft("ai_usd").toFixed(2), aiReview: getRiskConfig().aiReview }));
  api.put("/watch/settings", (req, res) => res.json(setWatchSettings(req.body || {})));
  api.post("/watch/run", (_req, res) => res.json({ jobId: enqueue("trading.watch", { trigger: "user", forceBrief: true }, { source: "ръчно", maxAttempts: 1 }) }));
  api.post("/watch/ack", (_req, res) => {
    ackAlerts();
    res.json({ ok: true });
  });

  api.get("/discovery", (_req, res) => {
    const S = discoverySettings();
    res.json({ settings: S, counters: counters(), progress: discoveryProgress(), runs: listRuns(80), leaderboard: leaderboard(), symbols: getRiskConfig().allowedSymbols.map((s) => ({ symbol: s, source: sourceFor(s) })), aiEnabled: aiEnabled(), bar: [1, 5, 10, 25, 50, 100].map((n) => ({ n, t: requiredT(n, S.alpha) })), vaults: listVaults() });
  });
  api.post("/discovery/vault/reset", (req, res) => {
    const symbol = String(req.body?.symbol || "").toUpperCase(), tf = String(req.body?.tf || "");
    if (!discoverySettings().markets.some((m) => m.symbol === symbol && m.tf === tf)) throw new Error("Няма такъв пазар в изследването.");
    resetVault({ symbol, tf });
    log("info", "backtest", `Strategy Discovery: финалният тест за ${symbol} ${tf} ще се заключи наново при следващото изследване`);
    res.json({ ok: true });
  });
  api.put("/discovery/settings", (req, res) => res.json(setDiscoverySettings(req.body || {})));
  api.post("/discovery/run", (_req, res) => res.json({ jobId: enqueue("trading.discover", { trigger: "user" }, { source: "ръчно", maxAttempts: 1 }) }));
  api.post("/discovery/:id/deploy", async (req, res) => {
    const lb = leaderboard().find((x) => x.id === req.params.id);
    if (!lb) throw new Error("Стратегията не е в класацията.");
    // your click = your approval (demo only; prepare still checks status and holdout)
    res.json(await requestAction("trading.deploy_discovery", { strategyId: lb.id, name: lb.name, symbol: lb.symbol, tf: lb.tf }, { trigger: "user", requestedBy: "ти", idemKey: `disc-deploy-u:${lb.id}:${Date.now()}` }));
  });

  // ── calendar ──
  api.get("/calendar", (_req, res) => res.json({ ...calendarState(), blackoutMin: getRiskConfig().newsBlackoutMin }));
  api.post("/calendar/refresh", async (_req, res) => {
    await refreshCalendar(true);
    res.json(calendarState());
  });
}
