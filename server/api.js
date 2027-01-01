import crypto from "node:crypto";
import express from "express";
import { checkHost } from "./core/remote.js";
import { bus, log } from "./bus.js";
import { aiEnabled } from "./config.js";
import { reviewSignal, estimateProduct, writeProductCopy, analyzeMarket } from "./ai.js";
import { notify } from "./discord-bot.js";
import { mountCommerceApi } from "./commerce-api.js";
import { mountAgentsApi } from "./agents-api.js";
import { mountAutopilotApi } from "./autopilot-api.js";
import { mountTradingLabApi } from "./trading-lab-api.js";
import { mountCommerceAutoApi } from "./commerce-auto-api.js";
import { mountAdsApi } from "./ads-api.js";
import { mountHomeApi } from "./home-api.js";
import { mountVoiceApi } from "./voice.js";
import { mountCreativeApi } from "./creative-api.js";
import { mountCommanderApi } from "./commander-api.js";
import { mountFactoryApi } from "./factory-api.js";
import { mountResearchApi } from "./research-api.js";
import { mountBusinessApi } from "./business-api.js";
import { mountLeadPilot } from "./leadpilot/routes.js";
import { mountSaasApi } from "./saas-api.js";
import { mountAutomationApi } from "./automation-api.js";
import { initAutomationSchedules } from "./automation/engine.js";
import { mountMcpApi } from "./mcp-api.js";
import { mountFinanceApi } from "./finance-api.js";
import { buildGraph, timeline, recordRecall, forgetRecall, recallSettings, setRecallSettings } from "./knowledge/graph.js";
import { mountHolo } from "./knowledge/holo.js";
import { analyzeScreen, visionTargets } from "./vision.js";
import { networkReport, resetNetworkReport } from "./core/net.js";
import { runOfflineDrill, lastDrill, webAssetsAudit } from "./core/offline.js";
import { initLeadPilotSchedules } from "./leadpilot/inquiries.js";
import { initRetentionSchedule } from "./leadpilot/data.js";
import { initSalesSchedules } from "./leadpilot/sales.js";
import { gatewayStatus, setGatewaySettings, gatewaySettings } from "./ai-gateway.js";
import { listShelf, PRIVACY_BG, handleAiCommand } from "./ai-shelf.js";
import { listReceipts, receiptTotals } from "./ai-receipts.js";
import { personality, setPersonality, STYLES } from "./personality.js";
import { listDecisions, openDecisions, answerDecision, postponeDecision, dismissDecision, requestMoreInfo, KINDS } from "./core/decisions.js";
import { listModules, pluginManifests, setModuleEnabled, moduleHealth, reloadPlugins, testPluginCapability } from "./core/capabilities.js";
import { listApprovals } from "./core/policy.js";
import { discoverGeminiModels } from "./ai-gemini.js";
import { ollamaModels } from "./ai-ollama.js";
import { lastValidation, validationHistory, reportMarkdown, GATES, AREA_LABEL } from "./validation.js";
import { enqueue as enqueueValidation } from "./core/queue.js";
import { audit } from "./audit.js";
import { SYMBOLS } from "./trading/symbols.js";
import { getRiskConfig, updateRiskConfig, rotateWebhookSecret, PROP_PRESETS, positionSize } from "./trading/risk.js";
import {
  tradingState, handleSignal, closePosition, updatePrice, updateTrade, resetPaperAccount, resetPropTracking, accountSnapshot,
  setStrategyProvider, setSignalReviewer,
} from "./trading/engine.js";
import {
  listDatasets, getDataset, loadBinance, loadCsv, loadSynthetic, runBacktest, marketSnapshot,
  listStrategies, saveStrategy, setStrategyEnabled, deleteStrategy, TEMPLATES,
} from "./trading/backtest.js";
import { handleBars } from "./trading/mt5.js";
import { handlePoll, handleResult, mt5Status, getBridgeToken, rotateBridgeToken, queueCloseTicket, queueCloseAll, pinCurrentAccount, MAGIC } from "./trading/mt5.js";
import { listTerminals, installEa, EA_SOURCE } from "./trading/mt5-install.js";
import {
  listProducts, upsertProduct, patchProduct, deleteProduct, scoreProduct, calcProfit, SCORE_WEIGHTS,
} from "./commerce/products.js";

/**
 * Local: everything. Public URL (VPS, NEXORA_PUBLIC_URL): the dashboard over HTTPS only (+ optional IP allowlist).
 * Any other host (e.g. a cloudflared tunnel): only the self-authenticating endpoints (webhooks, MT5 EA).
 */
const blockedSeen = new Map();
export function hostGuard(req, res, next) {
  const verdict = checkHost(req);
  if (!verdict) return next();
  // log each blocked path at most once a minute so a scanner cannot flood the audit log
  const key = `${req.method} ${req.path}`;
  if (!blockedSeen.has(key) || Date.now() - blockedSeen.get(key) > 60_000) {
    blockedSeen.set(key, Date.now());
    audit("alert", "tunnel", `Блокиран външен достъп: ${key} от ${req.ip} (host ${String(req.headers.host).slice(0, 60)}) — ${verdict.reason}`);
  }
  res.status(verdict.status).send("Forbidden");
}

function safeEqual(a, b) {
  const x = Buffer.from(String(a ?? ""));
  const y = Buffer.from(String(b ?? ""));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function mountApi(app, broadcast) {
  // Wiring between modules
  setStrategyProvider(() => {
    const items = listStrategies();
    return { known: items.map((s) => s.name), enabled: items.filter((s) => s.enabled).map((s) => s.name) };
  });
  setSignalReviewer((signal, ctx) => (aiEnabled() ? reviewSignal(signal, ctx) : null));
  bus.on("trading", (state) => broadcast({ type: "trading", state }));
  bus.on("trading.event", (ev) => {
    broadcast({ type: "trading.event", event: ev });
    notify(`📈 ${ev.title}`, ev.text);
  });
  const pushProducts = () => broadcast({ type: "products", products: listProducts() });
  const pushStrategies = () => broadcast({ type: "strategies", strategies: listStrategies() });

  // ── TradingView webhook ──
  const hits = [];
  app.post("/api/webhook/tradingview", express.text({ type: "*/*", limit: "64kb" }), async (req, res) => {
    const now = Date.now();
    while (hits.length && hits[0] < now - 60_000) hits.shift();
    if (hits.length >= 60) return res.status(429).json({ error: "rate limit" });
    hits.push(now);
    let body = req.body;
    if (typeof body === "string") {
      try {
        body = JSON.parse(body);
      } catch {
        return res.status(400).json({ error: "Съобщението на alert-а трябва да е JSON." });
      }
    }
    if (!safeEqual(body?.secret, getRiskConfig().webhookSecret)) {
      log("warn", "webhook", `Отхвърлен webhook с грешен secret от ${req.ip}`);
      audit("warn", "webhook", `TradingView webhook с грешен secret от ${req.ip}`);
      return res.status(401).json({ error: "bad secret" });
    }
    const { secret, ...signal } = body;
    try {
      const result = await handleSignal(signal, "tradingview");
      res.json({ status: result.status, id: result.id ?? null, note: result.note ?? null });
    } catch (err) {
      log("warn", "webhook", err.message);
      res.status(400).json({ error: err.message });
    }
  });

  const api = express.Router();
  api.use(express.json({ limit: "15mb" }));

  // ── trading ──
  api.get("/trading", (_req, res) =>
    res.json({
      ...tradingState(),
      config: getRiskConfig(),
      presets: PROP_PRESETS,
      symbols: Object.keys(SYMBOLS),
      strategies: listStrategies(),
      templates: TEMPLATES,
      datasets: listDatasets(),
    }),
  );
  api.put("/trading/config", (req, res) => {
    const cfg = updateRiskConfig(req.body);
    log("info", "risk", `Риск настройките са обновени${cfg.halted ? " · ТЪРГОВИЯТА Е СПРЯНА" : ""}`);
    bus.emit("trading", tradingState());
    broadcast({ type: "trading.config", config: cfg });
    res.json(cfg);
  });
  api.post("/trading/prop/reset", (_req, res) => {
    resetPropTracking();
    log("info", "risk", "Prop challenge: историята на дните и най-високият EOD баланс са нулирани");
    res.json({ ok: true, account: accountSnapshot().prop });
  });
  api.post("/trading/rotate-secret", (_req, res) => res.json({ webhookSecret: rotateWebhookSecret() }));
  api.post("/trading/signal", async (req, res) => res.json(await handleSignal(req.body, "manual")));
  api.post("/trading/price", (req, res) => {
    updatePrice(String(req.body.symbol).toUpperCase(), Number(req.body.price), "manual");
    bus.emit("trading", tradingState());
    res.json({ ok: true });
  });
  api.post("/trading/positions/:id/close", (req, res) => res.json(closePosition(req.params.id, Number(req.body?.price), "ръчно затваряне")));
  api.patch("/trading/trades/:id", (req, res) => res.json(updateTrade(req.params.id, req.body)));
  api.post("/trading/reset", (_req, res) => {
    resetPaperAccount();
    res.json({ ok: true });
  });
  api.post("/trading/size", (req, res) => {
    const cfg = getRiskConfig();
    const acc = tradingState().account;
    const riskPct = Number(req.body.riskPct) || cfg.riskPerTradePct;
    const riskAmount = (acc.balance * riskPct) / 100;
    res.json({ riskAmount, ...positionSize({ symbol: req.body.symbol, entry: Number(req.body.entry), stopLoss: Number(req.body.stopLoss), riskAmount, accountCurrency: cfg.accountCurrency, rates: acc.rates }) });
  });

  // ── MetaTrader 5 bridge ──
  // Called by the EA from this machine (the host guard keeps these off any tunnel).
  api.post("/mt5/poll", (req, res) => {
    const r = handlePoll(req.body);
    res.status(r.status).type("text/plain").send(r.text);
  });
  api.post("/mt5/result", (req, res) => res.sendStatus(handleResult(req.body).status));
  api.post("/mt5/bars", (req, res) => res.sendStatus(handleBars(req.body).status));
  // Dashboard
  api.get("/mt5", (_req, res) => res.json({ ...mt5Status(), token: getBridgeToken(), terminals: listTerminals(), url: "http://127.0.0.1:" + (process.env.PORT || 7777) }));
  api.post("/mt5/rotate-token", (_req, res) => res.json({ token: rotateBridgeToken() }));
  api.post("/mt5/pin", (_req, res) => res.json({ pinnedLogin: pinCurrentAccount() }));
  api.post("/mt5/install", async (req, res) => {
    const r = await installEa(String(req.body.terminalId));
    log(r.ok ? "ok" : "warn", "mt5", r.ok ? `EA инсталиран и компилиран: ${r.path}` : `EA: ${r.summary || r.log}`);
    res.json(r);
  });
  api.post("/mt5/close/:ticket", (req, res) => {
    if (!mt5Status().connected) throw new Error("MT5 не е свързан.");
    res.json(queueCloseTicket(req.params.ticket));
  });
  api.post("/mt5/close-all", (_req, res) => {
    if (!mt5Status().connected) throw new Error("MT5 не е свързан.");
    log("warn", "mt5", `Затваряне на всички NEXORA позиции (magic ${MAGIC})`);
    res.json(queueCloseAll());
  });
  api.get("/mt5/ea", (_req, res) => res.download(EA_SOURCE, "NexoraBridge.mq5"));

  // ── market data, backtests, strategies ──
  api.get("/datasets", (_req, res) => res.json(listDatasets()));
  api.post("/datasets/binance", async (req, res) => res.json(await loadBinance(req.body)));
  api.post("/datasets/csv", (req, res) => res.json(loadCsv(req.body)));
  api.post("/datasets/synthetic", (req, res) => res.json(loadSynthetic(req.body)));
  api.get("/datasets/:id/candles", (req, res) => {
    const { meta, candles } = getDataset(req.params.id);
    res.json({ meta, candles: candles.slice(-Math.min(2000, Number(req.query.last) || 300)) });
  });
  api.post("/backtest", (req, res) => {
    const result = runBacktest(req.body.datasetId, req.body.strategy);
    log("info", "backtest", `${result.strategy.name} · ${result.dataset.name}: ${result.stats.trades} сделки, ${result.stats.netPct}%`);
    res.json(result);
  });
  api.get("/strategies", (_req, res) => res.json(listStrategies()));
  api.post("/strategies", (req, res) => {
    const s = saveStrategy(req.body.strategy, req.body.lastBacktest);
    pushStrategies();
    res.json(s);
  });
  api.patch("/strategies/:id", (req, res) => {
    const s = setStrategyEnabled(req.params.id, req.body.enabled);
    log("info", "bots", `${s.name} → ${s.enabled ? "ВКЛЮЧЕН" : "изключен"}`);
    pushStrategies();
    res.json(s);
  });
  api.delete("/strategies/:id", (req, res) => {
    deleteStrategy(req.params.id);
    pushStrategies();
    res.json({ ok: true });
  });
  api.post("/market/analyze", async (req, res) => {
    const snapshot = marketSnapshot(req.body.datasetId);
    const analysis = aiEnabled() ? await analyzeMarket(snapshot, req.body.question) : null;
    res.json({ snapshot, analysis });
  });

  // ── commerce ──
  api.get("/commerce/products", (_req, res) => res.json({ products: listProducts(), weights: SCORE_WEIGHTS }));
  api.post("/commerce/score", (req, res) => res.json(scoreProduct(req.body)));
  api.post("/commerce/profit", (req, res) => res.json(calcProfit(req.body)));
  api.post("/commerce/products", (req, res) => {
    const p = upsertProduct(req.body.product, { id: req.body.id, ai: req.body.ai });
    log("ok", "commerce", `${p.name} · score ${p.score}/100 (${p.verdict})`);
    pushProducts();
    res.json(p);
  });
  api.patch("/commerce/products/:id", (req, res) => {
    const p = patchProduct(req.params.id, req.body);
    pushProducts();
    res.json(p);
  });
  api.delete("/commerce/products/:id", (req, res) => {
    deleteProduct(req.params.id);
    pushProducts();
    res.json({ ok: true });
  });
  api.post("/commerce/estimate", async (req, res) => res.json(await estimateProduct(req.body)));
  api.post("/commerce/products/:id/copy", async (req, res) => {
    const product = listProducts().find((p) => p.id === req.params.id);
    if (!product) throw new Error("Няма такъв продукт.");
    const copy = await writeProductCopy(product, req.body || {});
    const saved = patchProduct(product.id, { copy: { ...copy, createdAt: Date.now() } });
    log("ai", "commerce", `AI текстове за ${product.name}`);
    pushProducts();
    res.json(saved);
  });

  mountCommerceApi(api, broadcast);
  mountAgentsApi(api, broadcast);
  mountAutopilotApi(api, broadcast);
  mountTradingLabApi(api, broadcast);
  mountCommerceAutoApi(app, api, broadcast);
  mountAdsApi(api, broadcast);
  mountHomeApi(api);
  mountVoiceApi(api);
  bus.on("voice.studio", (settings) => broadcast({ type: "voice.studio", settings }));
  mountCreativeApi(api);
  mountCommanderApi(api, broadcast);
  mountFactoryApi(api, broadcast);
  mountResearchApi(api, broadcast);
  mountBusinessApi(api, broadcast);
  mountLeadPilot(app, api, broadcast);
  mountSaasApi(app, api, broadcast);
  mountAutomationApi(app, api, broadcast);
  mountMcpApi(api, broadcast);
  mountFinanceApi(api, broadcast);
  initLeadPilotSchedules();
  initRetentionSchedule();
  initSalesSchedules();
  initAutomationSchedules();
  // ── Decision Center ──
  bus.on("decisions.changed", () => broadcast({ type: "commerce.changed", what: "decisions" }));
  api.get("/decisions", (_req, res) => res.json({ open: openDecisions(), postponed: listDecisions({ status: "postponed" }), recent: listDecisions({ status: "answered,dismissed", limit: 30 }), approvals: listApprovals("pending", 50), kinds: KINDS }));
  api.post("/decisions/:id/answer", (req, res) => res.json(answerDecision(req.params.id, { option: req.body?.option ?? null, text: req.body?.text ?? "", by: "ти" })));
  api.post("/decisions/:id/postpone", (req, res) => res.json(postponeDecision(req.params.id, Number(req.body?.hours) || 24, "ти")));
  api.post("/decisions/:id/dismiss", (req, res) => res.json(dismissDecision(req.params.id, "ти")));
  api.post("/decisions/:id/more", (req, res) => res.json(requestMoreInfo(req.params.id, String(req.body?.question || "").slice(0, 500), "ти")));
  // ── modules & plugins ──
  api.get("/modules", async (_req, res) => res.json({ modules: listModules(), plugins: pluginManifests().map(({ dir, ...p }) => p), health: await moduleHealth() }));
  api.put("/modules/:id", (req, res) => res.json(setModuleEnabled(req.params.id, Boolean(req.body?.enabled), "ти")));
  // load newly enabled plugins (each in its sandbox) without a restart, and test a plugin capability by hand
  api.post("/modules/reload", async (_req, res) => res.json({ loaded: await reloadPlugins() }));
  api.post("/modules/capabilities/:capId/test", async (req, res) => res.json(await testPluginCapability(req.params.capId, req.body?.params || {})));
  // ── AI Gateway ──
  api.get("/ai/gateway", (_req, res) => res.json(gatewayStatus()));
  api.put("/ai/gateway", (req, res) => {
    const before = gatewayStatus().settings;
    const s = setGatewaySettings(req.body || {});
    if (before.privacy !== s.privacy) audit(s.privacy === "strict-offline" || s.privacy === "paid" ? "warn" : "info", "ai", `Режим на поверителност: ${PRIVACY_BG[s.privacy]} (ти, AI Gateway)`);
    log("info", "ai", `AI Gateway: режим ${s.mode} · платени доставчици ${s.allowPaid ? "разрешени" : "ЗАБРАНЕНИ"} · Gemini ${s.geminiTier === "paid" ? "платен" : "безплатен"} план`);
    res.json(gatewayStatus());
  });
  // Model Shelf: every model with "can it answer now, and why not"; receipts: who answered each request
  api.get("/ai/shelf", async (_req, res) => res.json(await listShelf()));
  api.get("/ai/receipts", (req, res) => res.json({ list: listReceipts(Math.max(1, Math.min(500, Number(req.query.limit) || 50))), totals24h: receiptTotals() }));
  // the same deterministic commands as in the HUD chat / voice ("използвай gemini", "офлайн режим", "стил кратко")
  api.post("/ai/command", async (req, res) => {
    const r = await handleAiCommand(String(req.body?.text || ""), { canChange: true, by: "ти" });
    res.json(r || { reply: null, command: null, note: "не е команда — отива към AI като обикновен въпрос" });
  });
  api.get("/ai/personality", (_req, res) => res.json({ settings: personality(), styles: Object.fromEntries(Object.entries(STYLES).map(([k, v]) => [k, v.label])) }));
  api.put("/ai/personality", (req, res) => res.json({ settings: setPersonality(req.body || {}) }));
  api.post("/ai/gateway/discover", async (_req, res) => {
    const models = await discoverGeminiModels();
    res.json({ count: models.length, status: gatewayStatus() });
  });
  api.get("/ai/gateway/ollama", async (_req, res) => {
    try {
      res.json({ ok: true, models: await ollamaModels() });
    } catch (err) {
      res.json({ ok: false, error: `Ollama не отговаря (${err.message})` });
    }
  });
  // ── Production Validation ──
  api.get("/validation", (_req, res) => res.json({ last: lastValidation(), history: validationHistory(), gates: Object.fromEntries(Object.entries(GATES).map(([k, g]) => [k, g.label])), areas: AREA_LABEL }));
  api.post("/validation/run", (_req, res) => res.json({ jobId: enqueueValidation("system.validate", { trigger: "ръчно" }, { source: "ръчно", maxAttempts: 1 }) }));
  api.get("/validation/report.md", (_req, res) => {
    const rep = lastValidation();
    if (!rep) return res.status(404).json({ error: "Още няма проверка." });
    res.setHeader("content-type", "text/markdown; charset=utf-8");
    res.setHeader("content-disposition", `attachment; filename="nexora-validation-${new Date(rep.at).toISOString().slice(0, 10)}.md"`);
    res.end(reportMarkdown(rep));
  });

  // ── Knowledge Galaxy, Total Recall, Time Machine, HOLO ──
  api.get("/knowledge/graph", (req, res) => res.json(buildGraph({ asOf: Number(req.query.asOf) || null, q: String(req.query.q || "").slice(0, 100) })));
  api.get("/knowledge/timeline", (req, res) => res.json(timeline({ q: String(req.query.q || "").slice(0, 100), from: Number(req.query.from) || 0, to: Number(req.query.to) || Date.now(), limit: Math.min(300, Number(req.query.limit) || 100) })));
  api.post("/knowledge/recall", (req, res) => res.json({ id: recordRecall({ kind: "note", title: String(req.body?.title || ""), body: String(req.body?.body || "") }) }));
  api.delete("/knowledge/recall/:id", (req, res) => res.json(forgetRecall({ id: req.params.id })));
  api.post("/knowledge/recall/forget", (req, res) => res.json(forgetRecall({ before: Number(req.body?.before) || null })));
  api.get("/knowledge/settings", (_req, res) => res.json(recallSettings()));
  api.put("/knowledge/settings", (req, res) => res.json(setRecallSettings(req.body || {})));
  mountHolo(app, api);
  // ── Screen Vision: only pictures YOU send; never stored ──
  api.get("/vision", (_req, res) => res.json(visionTargets()));
  api.post("/vision/analyze", async (req, res) => {
    try {
      res.json(await analyzeScreen({ image: req.body?.image, question: req.body?.question, allowCloud: req.body?.allowCloud === true }));
    } catch (err) {
      res.status(err.status || (err.quota ? 429 : 400)).json({ error: err.message });
    }
  });
  api.post("/vision/remember", (req, res) => res.json({ id: recordRecall({ kind: "vision", title: `Екран: ${String(req.body?.question || "").slice(0, 120) || "снимка"}`, body: String(req.body?.text || "").slice(0, 4000) }) }));
  // ── Network monitor and offline proof ──
  api.get("/netguard", (_req, res) => res.json({ ...networkReport(), privacy: gatewaySettings().privacy, lastDrill: lastDrill(), webAssets: webAssetsAudit() }));
  api.post("/netguard/reset", (_req, res) => {
    resetNetworkReport();
    res.json({ ok: true });
  });
  api.post("/offline/drill", async (_req, res) => res.json(await runOfflineDrill({ by: "ти" })));

  api.use((err, _req, res, _next) => {
    const message = err?.issues ? err.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") : err?.message || String(err);
    // an error that says what it is (404 not found, 409 conflict / not configured…) keeps its code; the rest is 400
    const st = err?.type === "entity.too.large" ? 413 : Number.isInteger(err?.status) && err.status >= 400 && err.status < 600 ? err.status : 400;
    res.status(st).json({ error: err?.type === "entity.too.large" ? "Твърде голяма заявка." : message });
  });

  app.use("/api", api);
}

export function overviewData() {
  const t = tradingState();
  const strategies = listStrategies();
  const products = listProducts();
  return {
    trading: { account: t.account, stats: t.stats, equityHistory: t.equityHistory.slice(-200) },
    strategies,
    products,
  };
}
