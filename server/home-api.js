// GET /api/home — everything the "Днес" home screen needs in one call: what needs attention + a snapshot of every area.
import { getPolicy, listApprovals, budgetUsage, listUnknownOutcomes } from "./core/policy.js";
import { kvGet } from "./core/db.js";
import { tradingState } from "./trading/engine.js";
import { getRiskConfig } from "./trading/risk.js";
import { mt5Status } from "./trading/mt5.js";
import { deployments, lastReconcile } from "./trading/runner.js";
import { listProducts } from "./commerce/products.js";
import { allOrders, listStores } from "./commerce/shopify.js";
import { profitReport } from "./commerce/insights.js";
import { lastSupplierReconcile } from "./commerce/fulfillment.js";
import { supportStats } from "./commerce/support.js";
import { listReturns } from "./commerce/returns.js";
import { lastGuard } from "./ads/rules.js";
import { spendToday, connected as adsConnected } from "./ads/ops.js";
import { listTasks, todayStats } from "./tasks.js";
import { auditSummary } from "./audit.js";
import { listBackups } from "./core/backup.js";
import { aiEnabled } from "./config.js";
import { openAlerts } from "./trading/watch.js";
import { lastValidation } from "./validation.js";
import { businessSignals } from "./business/hub.js";
import { saasActions } from "./saas/manager.js";
import { openDecisions } from "./core/decisions.js";
import { listDatasets, listStrategies } from "./trading/backtest.js";
import { listProducts as listSaasProducts, listPlans, listSubscriptions } from "./saas/manager.js";
import { listTenants } from "./leadpilot/tenants.js";
import { getFx, refreshFx, fxSettings, setFxSettings, BASE } from "./core/money.js";

export function homeData() {
  const att = [];
  const add = (level, area, text, href) => att.push({ level, area, text, href });
  const P = getPolicy();
  const today = new Date().toLocaleDateString("sv-SE");

  if (P.emergency.active) add("alert", "Autopilot", `EMERGENCY STOP е активен: ${P.emergency.reason || ""}`, "#/autopilot");
  const unknown = listUnknownOutcomes();
  if (unknown.length) add("alert", "Autopilot", `${unknown.length} действия с неизвестен изход след срив — провери ги ръчно`, "#/approvals");
  const pending = listApprovals("pending", 200);
  if (pending.length) add("warn", "Autopilot", `${pending.length} ${pending.length === 1 ? "действие чака" : "действия чакат"} твоето одобрение`, "#/approvals");

  // trading
  const t = tradingState();
  const cfg = getRiskConfig();
  const m5 = mt5Status();
  if (cfg.halted) add("warn", "Трейдинг", "Търговията е спряна (Risk Manager)", "#/risk");
  if (cfg.mode === "mt5demo" && !m5.ready) add("alert", "Трейдинг", `Режим MT5 DEMO, но мостът не е готов: ${m5.blocked || "EA не е свързан"}`, "#/mt5");
  for (const i of (lastReconcile()?.issues || []).filter((x) => x.level === "alert")) add("alert", "Трейдинг", i.text, "#/runner");
  for (const w of openAlerts(12).slice(-3).reverse()) add(w.level, "Market Watch", w.title, "#/watch");
  const deps = deployments();

  // shop & orders
  const orders = allOrders();
  const paidWaiting = orders.filter((o) => !o.cancelled && o.financial === "PAID" && /UNFULFILLED/.test(o.fulfillment || "") && !o.supplier?.orderId);
  if (paidWaiting.length) add("info", "Поръчки", `${paidWaiting.length} платени поръчки чакат изпращане към доставчик`, "#/orders");
  for (const i of (lastSupplierReconcile()?.issues || []).filter((x) => x.level === "alert").slice(0, 3)) add("alert", "Поръчки", `${i.order}: ${i.text}`, "#/fulfillment");
  const sup = supportStats();
  if (sup.overdue) add("warn", "Поръчки", `${sup.overdue} просрочени запитвания от клиенти`, "#/support");
  else if (sup.open) add("info", "Поръчки", `${sup.open} отворени запитвания${sup.high ? ` (${sup.high} спешни)` : ""}`, "#/support");
  const returnsWaiting = listReturns().filter((r) => r.status === "requested");
  if (returnsWaiting.length) add("info", "Поръчки", `${returnsWaiting.length} заявки за връщане чакат решение`, "#/returns");
  const products = listProducts();
  for (const p of products.filter((x) => x.supplierAlert).slice(0, 3)) add("warn", "Магазин", `${p.name}: ${p.supplierAlert.problems.join("; ")}`, "#/pipeline");
  const drop = products.filter((x) => x.suggestion === "drop");
  if (drop.length) add("info", "Магазин", `${drop.length} продукта в тест без продажби — реши дали да ги спреш`, "#/pipeline");

  // subscriptions
  for (const a of saasActions().filter((x) => x.level !== "info").slice(0, 3)) add(a.level, "SaaS", `${a.title} — ${a.why}`, "#/saas");

  for (const s of businessSignals().slice(0, 3)) add(s.level, "Бизнес", s.text, "#/business");

  // ads
  const g = lastGuard();
  if (g?.level === "stop") add("alert", "Реклама", "Дневният/месечният лимит е достигнат — кампаниите са спрени", "#/ads");
  else if (g?.level === "nocap") add("warn", "Реклама", "Има активни кампании без лимит на разхода в NEXORA", "#/ads");
  else if (g?.level === "warn") add("warn", "Реклама", `Разходът днес е близо до лимита (${g.spentDay} от ${g.capDay})`, "#/ads");

  // system
  const sec = auditSummary(24);
  if (sec.alerts) add("warn", "Защита", `${sec.alerts} блокирани опита за достъп за 24 ч.`, "#/security");
  const lastBackup = listBackups()[0];
  if (!lastBackup || Date.now() - lastBackup.createdAt > 2 * 86400_000) add("warn", "Система", lastBackup ? "Последният backup е на повече от 2 дни" : "Още няма backup на данните", "#/security");
  else if (lastBackup.verified === false) add("alert", "Система", "Последният backup не мина проверката — предишните са запазени", "#/security");
  const health = kvGet("db.health", null);
  if (health && !health.ok) add("alert", "Система", "Базата данни има повреда — спри NEXORA и възстанови последния проверен backup", "#/security");
  const fx = getFx();
  if (!fx) add("warn", "Финанси", "Няма валутни курсове — маржовете в USD/EUR не могат да се сметнат точно", "#/finance");
  else if (fx.stale) add("warn", "Финанси", `Валутните курсове са от ${fx.date} — автоматичните плащания чакат одобрение`, "#/finance");
  const qs = openDecisions();
  if (qs.length) add(qs.some((d) => ["critical", "high"].includes(d.priority)) ? "alert" : "warn", "Решения", `${qs.length} ${qs.length === 1 ? "въпрос чака" : "въпроса чакат"} твоя отговор: ${qs[0].title}`, "#/decisions");
  const val = lastValidation();
  if (val?.totals.fail) add("warn", "Система", `Production Validation: ${val.totals.fail} ${val.totals.fail === 1 ? "проблем" : "проблема"} (${val.results.filter((x) => x.status === "fail").slice(0, 2).map((x) => x.title).join(", ")})`, "#/validation");
  if (!aiEnabled()) add("info", "Nexora", "AI ядрото е офлайн — добави ANTHROPIC_API_KEY в .env", "#/settings");
  const urgent = listTasks().filter((x) => x.status !== "done" && x.priority === "high");
  if (urgent.length) add("warn", "Задачи", `${urgent.length} спешни задачи`, "#/tasks");

  const order = { alert: 0, warn: 1, info: 2 };
  att.sort((a, b) => order[a.level] - order[b.level]);

  const report30 = profitReport({ days: 30 });
  const todays = orders.filter((o) => !o.cancelled && String(o.createdAt).slice(0, 10) === today);
  const stage = (s) => products.filter((p) => (p.status || "research") === s).length;
  return {
    attention: att,
    autopilot: { globalMode: P.globalMode, emergency: P.emergency.active, pending: pending.length, engines: Object.fromEntries(Object.entries(P.engines).map(([k, v]) => [k, v.enabled ? v.mode : "off"])) },
    trading: { mode: cfg.mode, halted: cfg.halted, venue: t.venue, currency: cfg.accountCurrency, equity: t.account.equity, balance: t.account.balance, todayPnl: t.account.todayPnl, open: t.account.positions.length, openRisk: t.account.openRisk, startingBalance: cfg.startingBalance, runners: deps.filter((d) => !d.deployment.paused).length, mt5: m5.ready ? "ready" : m5.connected ? "blocked" : "offline", equityHistory: t.equityHistory.slice(-120).map((p) => p.equity) },
    shop: { currency: report30.currency, ordersToday: todays.length, revenueToday: +todays.reduce((s, o) => s + o.total, 0).toFixed(2), revenue30: report30.revenue, profit30: report30.profit ?? null, orders30: report30.orders, pipeline: { research: stage("research"), candidate: stage("candidate"), listed: stage("listed"), testing: stage("testing"), winner: stage("winner") } },
    orders: { waiting: paidWaiting.length, tickets: sup.open, overdue: sup.overdue, returns: returnsWaiting.length },
    ads: { connected: adsConnected().length, spendToday: spendToday(), capDay: P.budgets.ad_spend.daily, level: g?.level ?? null },
    ai: { enabled: aiEnabled(), tasks: todayStats(), spendToday: +budgetUsage("ai_usd").day.toFixed(2), budgetDay: P.budgets.ai_usd.daily },
    backup: lastBackup ? { at: lastBackup.createdAt } : null,
    // what already exists, for the first-steps guide on the home screen
    start: { data: listDatasets().length > 0 || listStrategies().some((s) => s.validation), // datasets live in memory, a Lab result survives a restart
      strategy: listStrategies().length > 0, validated: listStrategies().some((s) => ["validated", "forward", "approved"].includes(s.status)), running: deps.length > 0,
      product: products.length > 0, supplier: products.some((p) => p.supplier), store: listStores().length > 0, listed: products.some((p) => ["listed", "testing", "winner"].includes(p.status)),
      offer: listSaasProducts().length > 0, plan: listSaasProducts().some((p) => listPlans(p.id).length > 0), client: listTenants().length > 0, subscriber: listSubscriptions().length > 0 },
    at: Date.now(),
  };
}

export function mountHomeApi(api) {
  api.get("/home", (_req, res) => res.json(homeData()));
  // currencies (base EUR; ECB reference rates)
  const money = () => {
    const fx = getFx();
    return { base: BASE, settings: fxSettings(), fx: fx && { date: fx.date, source: fx.source, stale: fx.stale, fetchedAt: fx.fetchedAt, rates: Object.fromEntries(["USD", "GBP", "BGN", "CHF", "PLN", "RON", "CZK", "SEK", "JPY", "CNY"].filter((c) => fx.rates[c]).map((c) => [c, fx.rates[c]])) } };
  };
  api.get("/money", (_req, res) => res.json(money()));
  api.put("/money", (req, res) => {
    setFxSettings(req.body || {});
    res.json(money());
  });
  api.post("/money/refresh", async (_req, res) => {
    await refreshFx();
    res.json(money());
  });
}
