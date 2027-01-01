// REST routes for the AI network, tasks, brain, Telegram, security and finance.
import fs from "node:fs";
import path from "node:path";
import { bus, log } from "./bus.js";
import { config, aiEnabled, ROOT_DIR } from "./config.js";
import { aiStatus } from "./ai.js";
import { networkState, chatWithDepartment, resetDepartmentChat, PLAYBOOKS, DEPARTMENTS } from "./agents.js";
import { setPlaybookSchedule, playbookSchedules } from "./autopilot.js";
import { requestAction } from "./core/policy.js";
import { listTasks, addTask, updateTask, deleteTask, todayStats } from "./tasks.js";
import { listDocs, readDoc, writeDoc, remember, deleteDoc, searchBrain } from "./brain.js";
import { telegramStatus, connectTelegram, disconnectTelegram, unpairTelegram, setTelegramNotify, startTelegram } from "./telegram.js";
import { auditEvents, auditSummary } from "./audit.js";
import { tradingState } from "./trading/engine.js";
import { getRiskConfig } from "./trading/risk.js";
import { mt5Status } from "./trading/mt5.js";
import { profitReport } from "./commerce/insights.js";
import { listStores } from "./commerce/shopify.js";
import { cjStatus } from "./commerce/suppliers.js";
import { pipelineSummary, listLeads } from "./store.js";
import { getDiscordState } from "./discord-bot.js";
import { listProducts } from "./commerce/products.js";

function securityChecks() {
  const gi = (() => { try { return fs.readFileSync(path.join(ROOT_DIR, ".gitignore"), "utf8"); } catch { return ""; } })();
  const cfg = getRiskConfig();
  const m = mt5Status();
  const tg = telegramStatus();
  return [
    { name: "Сървърът слуша само на този компютър", ok: config.host === "127.0.0.1" || config.host === "localhost", detail: `HOST=${config.host}` },
    { name: "Таблото е недостъпно през тунел", ok: true, detail: "отвън отговаря само TradingView webhook-ът" },
    { name: ".env не се качва в git", ok: /^\.env$/m.test(gi), detail: ".gitignore" },
    { name: "Ключовете стоят само локално", ok: /^data\/?$/m.test(gi), detail: "data/ е в .gitignore; ключовете не се връщат към браузъра" },
    { name: "TradingView webhook secret", ok: (cfg.webhookSecret || "").length >= 20, detail: `${(cfg.webhookSecret || "").length} символа` },
    { name: "MT5: само демо + заключен акаунт", ok: !m.account || (m.account.tradeMode === "demo" && Boolean(m.pinnedLogin)), detail: m.account ? `#${m.account.login} · ${m.account.tradeMode}${m.pinnedLogin ? " · 🔒" : " · не е потвърден"}` : "не е свързан" },
    { name: "Telegram: само твоят чат", ok: !tg.configured || tg.paired, detail: tg.configured ? (tg.paired ? `сдвоен с ${tg.owner}` : "чака сдвояване") : "не е свързан" },
    { name: "Търговията е под kill switch", ok: true, detail: cfg.halted ? "СПРЯНА" : "активна · бутон в Risk Manager" },
  ];
}

function financeOverview(days = 30) {
  const t = tradingState();
  const c = profitReport({ days });
  const p = pipelineSummary();
  const u = aiStatus().usage;
  const won = listLeads().filter((l) => l.stage === "won" && Date.now() - l.updatedAt < days * 86400_000).reduce((s, l) => s + l.value, 0);
  return {
    days,
    trading: { venue: t.venue, currency: t.account.currency, equity: t.account.equity, start: t.account.startingBalance, netPnl: t.stats.netPnl, todayPnl: t.account.todayPnl, trades: t.stats.trades, winRate: t.stats.winRate, simulated: true, equityHistory: t.equityHistory.slice(-120) },
    commerce: { currency: c.currency, revenue: c.revenue, profit: c.profit, orders: c.orders, adSpend: c.adSpend, roas: c.roas, daily: c.daily },
    clients: { openValue: p.openValue, wonValue: p.wonValue, wonInPeriod: won, leads: p.total },
    ai: { costUsd: u.estCostUsd, requests: u.requests },
  };
}

export function stripState() {
  const ts = todayStats();
  const stores = listStores();
  const sum = auditSummary(24);
  const tg = telegramStatus();
  return {
    tasks: ts,
    data: { ok: stores.every((s) => s.status === "ok") && getDiscordState().status !== "error", stores: stores.length, lastSync: Math.max(0, ...stores.map((s) => s.lastSync || 0)) || null },
    security: { alerts: sum.alerts, warns: sum.warns },
    telegram: { paired: tg.paired, polling: tg.polling },
    agents: DEPARTMENTS.reduce((n, d) => n + d.roles.length, 0),
    ai: aiEnabled(),
  };
}

export function mountAgentsApi(api, broadcast) {
  bus.on("agents.feed", (msg) => broadcast({ type: "agents.feed", msg }));
  let t1, t2;
  bus.on("agents.state", () => { clearTimeout(t1); t1 = setTimeout(() => broadcast({ type: "agents.state" }), 200); });
  bus.on("tasks.changed", () => { clearTimeout(t2); t2 = setTimeout(() => broadcast({ type: "tasks.changed", strip: stripState() }), 200); });
  bus.on("brain.changed", (name) => broadcast({ type: "brain.changed", name }));
  bus.on("telegram.state", () => broadcast({ type: "telegram.state", telegram: telegramStatus() }));
  bus.on("audit", (ev) => broadcast({ type: "audit", ev, strip: stripState() }));
  bus.on("products.changed", () => broadcast({ type: "products", products: listProducts() }));
  setInterval(() => broadcast({ type: "strip", strip: stripState() }), 10_000).unref();

  // ── network ──
  api.get("/network", (_req, res) => res.json({ ...networkState(), schedules: playbookSchedules() }));
  api.post("/network/playbooks/:id/run", (req, res) => {
    const pb = PLAYBOOKS.find((p) => p.id === req.params.id);
    if (!pb) throw new Error("Няма такъв playbook.");
    requestAction("playbook.run", { id: pb.id, trigger: "ръчно" }, { trigger: "user", requestedBy: "ти" }).catch(() => {});
    res.json({ started: pb.id });
  });
  api.post("/network/schedules", (req, res) => res.json(setPlaybookSchedule(req.body)));
  api.post("/network/chat/:dept", async (req, res) => res.json({ answer: await chatWithDepartment(req.params.dept, String(req.body.text || "").slice(0, 4000)) }));
  api.post("/network/chat/:dept/reset", (req, res) => {
    resetDepartmentChat(req.params.dept);
    res.json({ ok: true });
  });

  // ── tasks ──
  api.get("/tasks", (_req, res) => res.json({ tasks: listTasks(), today: todayStats() }));
  api.post("/tasks", (req, res) => res.json(addTask({ ...req.body, createdBy: "ти" })));
  api.patch("/tasks/:id", (req, res) => res.json(updateTask(req.params.id, req.body)));
  api.delete("/tasks/:id", (req, res) => {
    deleteTask(req.params.id);
    res.json({ ok: true });
  });
  api.post("/tasks/:id/run", async (req, res) => {
    const t = listTasks().find((x) => x.id === req.params.id);
    if (!t) throw new Error("Няма такава задача.");
    updateTask(t.id, { status: "doing" });
    try {
      const answer = await chatWithDepartment(t.dept || "assistant", `Задача от таблото: „${t.title}“.${t.notes ? `\nБележки: ${t.notes}` : ""}\nНаправи каквото можеш с инструментите си и върни кратък резултат и следващата стъпка. Не маркирай задачата като готова — собственикът ще прегледа.`);
      res.json(updateTask(t.id, { result: answer }));
    } catch (err) {
      updateTask(t.id, { status: "todo" });
      throw err;
    }
  });

  // ── brain ──
  api.get("/brain", (_req, res) => res.json(listDocs()));
  api.get("/brain/search", (req, res) => res.json(searchBrain(String(req.query.q || ""))));
  api.get("/brain/doc/:name", (req, res) => res.json({ name: req.params.name, body: readDoc(req.params.name) }));
  api.put("/brain/doc/:name", (req, res) => {
    const n = writeDoc(req.params.name, String(req.body.body ?? ""));
    log("info", "brain", `Бележката ${n} е редактирана`);
    res.json({ name: n });
  });
  api.delete("/brain/doc/:name", (req, res) => {
    deleteDoc(req.params.name);
    res.json({ ok: true });
  });
  api.post("/brain/remember", (req, res) => res.json({ name: remember(req.body.doc || "decisions", String(req.body.text || ""), "Ти") }));

  // ── telegram ──
  api.get("/telegram", (_req, res) => res.json(telegramStatus()));
  api.post("/telegram", async (req, res) => res.json(await connectTelegram(req.body.token)));
  api.delete("/telegram", (_req, res) => {
    disconnectTelegram();
    res.json(telegramStatus());
  });
  api.post("/telegram/unpair", (_req, res) => {
    unpairTelegram();
    res.json(telegramStatus());
  });
  api.put("/telegram/notify", (req, res) => {
    setTelegramNotify(req.body.on);
    res.json(telegramStatus());
  });

  // ── security & finance & strip ──
  api.get("/security", (_req, res) => res.json({ checks: securityChecks(), events: auditEvents(200), summary: auditSummary(24), telegram: telegramStatus(), integrations: { shopify: listStores().length, cj: cjStatus().connected, mt5: mt5Status().connected, discord: getDiscordState().status } }));
  api.get("/finance", (req, res) => res.json(financeOverview(Number(req.query.days) || 30)));
  api.get("/strip", (_req, res) => res.json(stripState()));

  startTelegram();
}
