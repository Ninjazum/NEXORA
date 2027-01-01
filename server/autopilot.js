// Autopilot wiring: the concrete actions and background jobs of each engine, built on the core policy engine.
import { bus, log } from "./bus.js";
import { kvGet, kvSet, execLog } from "./core/db.js";
import { toBase, supplierToBase, fxGuard, FxError, BASE, refreshFx } from "./core/money.js";
import { registerJob, ensureSchedule, upsertSchedule, listSchedules, enqueue, startQueue } from "./core/queue.js";
import { registerAction, requestAction, effectiveMode, getPolicy, onEmergencyStop, recordSpend, budgetLeft } from "./core/policy.js";
import { listProducts, patchProduct } from "./commerce/products.js";
import { orderNet } from "./commerce/order-net.js";
import { allOrders, orderAddress, setOrderSupplier, publishProduct, syncAllStores, listStores } from "./commerce/shopify.js";
import { createSupplierOrder } from "./commerce/suppliers.js";
import { checkDueCompetitors } from "./commerce/competitors.js";
import { handleSignal, setTradingGate, setRiskScaler } from "./trading/engine.js";
import { runPortfolio, riskScaleFor } from "./trading/portfolio.js";
import { updateRiskConfig } from "./trading/risk.js";
import { mt5Status, queueCloseAll } from "./trading/mt5.js";
import { PLAYBOOKS, runPlaybook } from "./agents.js";
import { notifyOwner } from "./agents.js";
import { jsonFile } from "./jsonfile.js";
import { addTask, listTasks } from "./tasks.js";
import { validateStrategy } from "./trading/lab.js";
import { runnerTick, reconcile, scanMarkets } from "./trading/runner.js";
import { refreshCalendar } from "./trading/calendar.js";
import { runDiscovery } from "./trading/discovery.js";
import { deployStrategy } from "./trading/runner.js";
import { getStrategy } from "./trading/backtest.js";
import { generateStrategy, marketBrief, completeText, generateVideoScript, generateLandingPage } from "./ai.js";
import { advanceMissions, nudgeWaiting, wakeStep, recurMission, getMission, decideRevision } from "./commander.js";
import { proposeRevision } from "./commander-api.js";
import { setDecisionNotifier, getDecision, addNote } from "./core/decisions.js";
import { loadPlugins } from "./core/capabilities.js";
import { runValidation } from "./validation.js";
import { probeAi } from "./ai.js";
import { voiceStatus } from "./voice.js";
import { runHunter } from "./commerce/pipeline.js";
import { createScript, createLanding } from "./creative/studio.js";
import { checkCompliance } from "./ads/creatives.js";
import { runWatch } from "./trading/watch.js";
import { aiEnabled } from "./config.js";
import { initCommerceAutopilot } from "./autopilot-commerce.js";
import { initAdsAutopilot } from "./autopilot-ads.js";
import { aiAvailable, whyNoAi } from "./ai-gateway.js";

const DEPT_ENGINE = { intel: "intelligence", commerce: "commerce", marketing: "marketing", trading: "trading" };

// ── helpers ──────────────────────────────────────────────────

function findOrder(storeId, orderId) {
  const o = allOrders().find((x) => x.storeId === storeId && x.id === orderId);
  if (!o) throw new Error("Поръчката не е намерена — синхронизирай магазина.");
  return o;
}

/**
 * The number CJ gets. "#1001" exists in every Shopify store, and CJ answers a number it already knows with the OLD order —
 * the second store's customer would get nothing. The tail of Shopify's own order id makes it unique.
 */
export const supplierOrderNumber = (o) => `${o.name}-${String(o.id).split("/").pop()}`.replace(/\s+/g, "").slice(-50);

/** Order lines mapped to linked CJ variants, with the estimated supplier cost. */
export function supplierPlan(order) {
  const products = listProducts();
  const lines = [];
  let cost = 0, logistic = null;
  const missing = [];
  for (const li of order.items) {
    const quantity = li.toSend ?? li.quantity; // without items the customer cancelled or you already sent
    if (!(quantity > 0)) continue;
    const p = products.find((x) => x.shopify && (x.shopify.variantId === li.variantId || x.shopify.productId === li.productId || (li.sku && x.shopify.sku === li.sku)));
    if (!p?.supplier?.vid) {
      missing.push(li.title);
      continue;
    }
    lines.push({ vid: p.supplier.vid, quantity });
    cost += (p.supplier.cost + p.supplier.shipping) * quantity;
    logistic ||= p.supplier.logistic;
  }
  return { lines, cost: +cost.toFixed(2), logistic, missing };
}

// ── actions ──────────────────────────────────────────────────

registerAction("cj.create_order", {
  engine: "fulfillment",
  external: true,
  // after a crash: recorded → done; otherwise CJ may hold an order NEXORA never saw → unknown (you check in CJ)
  reconcile: async ({ storeId, orderId }) => {
    const o = allOrders().find((x) => x.storeId === storeId && x.id === orderId);
    return o?.supplier?.orderId ? { done: true, result: { orderId: o.supplier.orderId, status: o.supplier.status } } : null;
  },
  title: (p) => `CJ поръчка за ${p.orderName || p.orderId}`,
  prepare: async ({ storeId, orderId }) => {
    const o = findOrder(storeId, orderId);
    if (o.cancelled) return { block: "поръчката е отказана" };
    if (o.supplier?.orderId) return { block: `вече има CJ поръчка ${o.supplier.orderId}` };
    if (o.financial !== "PAID") return { block: `плащането е „${o.financial}“, не PAID` };
    const plan = supplierPlan(o);
    if (o.moreItems) return { block: "над 50 различни артикула — NEXORA не ги вижда всички, поръчай я ръчно в CJ" };
    if (!plan.missing.length && !plan.lines.length) return { block: "няма артикули за изпращане" };
    if (plan.missing.length) return { block: `няма свързан доставчик за: ${plan.missing.join(", ")}` };
    const L = getPolicy().limits.fulfillment;
    // Both sides in EUR: order net (store currency -> EUR) vs CJ cost (USD -> EUR incl. the card conversion fee)
    let netEur, costEur;
    try {
      netEur = toBase(orderNet(o), o.currency);
      costEur = supplierToBase(plan.cost, "USD");
    } catch (err) {
      if (err instanceof FxError) return { block: err.message };
      throw err;
    }
    const marginPct = netEur > 0 ? ((netEur - costEur) / netEur) * 100 : -100;
    const details = { order: o.name, store: o.storeName, revenueNet: `${orderNet(o).toFixed(2)} ${o.currency} = ${netEur.toFixed(2)} ${BASE}`, supplierCost: `${plan.cost} USD = ${costEur.toFixed(2)} ${BASE} (с такса за превалутиране)`, marginPct: +marginPct.toFixed(1), lines: o.items.map((i) => `${i.quantity}× ${i.title}`) };
    let needsApproval = fxGuard();
    if (needsApproval) needsApproval = `${needsApproval} — маржът може да е неточен`;
    else if (plan.cost > L.maxOrderCost) needsApproval = `себестойност $${plan.cost} > лимит $${L.maxOrderCost}`;
    else if (marginPct < L.minMarginPct) needsApproval = `марж ≈${marginPct.toFixed(1)}% < минимум ${L.minMarginPct}%`;
    return { amount: plan.cost, budget: "supplier_orders", currency: "USD", details, needsApproval };
  },
  run: async ({ storeId, orderId, logistic }) => {
    const o = findOrder(storeId, orderId);
    if (o.supplier?.orderId) throw Object.assign(new Error(`вече има CJ поръчка ${o.supplier.orderId}`), { permanent: true });
    const plan = supplierPlan(o);
    const addr = await orderAddress(storeId, orderId); // protected customer data — read only now
    const r = await createSupplierOrder({ orderNumber: supplierOrderNumber(o), address: addr.shippingAddress, lines: plan.lines, logisticName: logistic || plan.logistic || "CJPacket Ordinary", email: addr.email, phone: addr.phone });
    setOrderSupplier(storeId, orderId, { source: "cj", orderId: r.orderId, status: r.status, createdAt: Date.now(), estCost: plan.cost });
    return { orderId: r.orderId, status: r.status, actualAmount: plan.cost };
  },
});

registerAction("shopify.publish_draft", {
  engine: "commerce",
  external: true,
  reconcile: async ({ productId }) => {
    const p = listProducts().find((x) => x.id === productId);
    return p?.shopify?.productId ? { done: true, result: p.shopify } : null; // else a draft may exist without a link → check Shopify
  },
  title: (p) => `Shopify чернова: ${p.productName || p.productId}`,
  prepare: async ({ productId, storeId }) => {
    const p = listProducts().find((x) => x.id === productId);
    if (!p) return { block: "няма такъв продукт" };
    if (!listStores().some((s) => s.id === storeId)) return { block: "няма такъв магазин" };
    return { details: { product: p.name, price: p.sellPrice, score: p.score, hasCopy: Boolean(p.copy) }, needsApproval: p.copy ? null : "няма AI текстове" };
  },
  run: async ({ productId, storeId }) => {
    const p = listProducts().find((x) => x.id === productId);
    const link = await publishProduct(storeId, p); // always status DRAFT — going live stays your decision in Shopify
    patchProduct(p.id, { shopify: link });
    bus.emit("products.changed");
    return link;
  },
});

registerAction("playbook.run", {
  engine: "core",
  external: false,
  retrySafe: true, // analysis only
  title: (p) => `Playbook: ${PLAYBOOKS.find((x) => x.id === p.id)?.name ?? p.id}`,
  prepare: async ({ id }) => {
    const pb = PLAYBOOKS.find((x) => x.id === id);
    if (!pb) return { block: "няма такъв playbook" };
    if (pb.usesAi && !aiAvailable()) return { block: `AI не е наличен: ${whyNoAi()}` };
    return {};
  },
  run: async ({ id, trigger }) => runPlaybook(id, {}, trigger || "autopilot"),
});

registerAction("trading.execute_signal", {
  engine: "trading",
  external: true,
  ttlMs: getPolicy().limits.approvals.signalTtlMin * 60_000, // a trading signal is stale within minutes
  title: (p) => `${String(p.signal.action).toUpperCase()} ${p.signal.symbol} @ ${p.signal.price ?? "пазар"} (${p.source})`,
  prepare: async ({ signal }) => ({ details: { sl: signal.sl, tp: signal.tp, strategy: signal.strategy, note: "Рискът се проверява отново при изпълнение" } }),
  run: async ({ signal, source }) => handleSignal(signal, source, { preApproved: true }),
});

// Strategy Discovery → demo trading. Demo/paper only (the runner never touches a live account).
registerAction("trading.deploy_discovery", {
  engine: "trading",
  external: true, // starts automated (demo) trading → approval in ASSISTED
  retrySafe: true, // deploying the same version again changes nothing
  title: (p) => `Стратегия в демо търговия: ${p.name} (${p.symbol} ${p.tf})`,
  prepare: async ({ strategyId, symbol, tf }) => {
    const s = getStrategy(strategyId);
    if (!s) return { block: "стратегията вече не съществува" };
    if (s.status !== "validated") return { block: `статус ${s.status}` };
    if (!s.holdout) return { block: "няма holdout тест" };
    return { details: { holdout: `${s.holdout.trades} сделки · ${s.holdout.expR}R · PF ${s.holdout.pf} · t ${s.holdout.t} (нужно ${s.holdout.need} при ${s.holdout.tested} теста)`, market: `${symbol} ${tf}`, note: "само paper / MT5 демо — forward тест преди одобрение" } };
  },
  run: async ({ strategyId, symbol, tf }) => {
    const d = deployStrategy(strategyId, { symbols: [symbol], tf });
    return { status: d.status, version: d.version };
  },
});

// Autonomous playbooks run per engine: map department → engine for the mode check.
export async function autoPlaybook(id, trigger) {
  const pb = PLAYBOOKS.find((x) => x.id === id);
  const engine = DEPT_ENGINE[pb?.dept];
  if (engine && effectiveMode(engine) === "manual") {
    execLog(engine, "playbook.run", "skipped", `${pb.name} — ${engine} е в ръчен режим или изключен`);
    return { status: "skipped" };
  }
  return requestAction("playbook.run", { id, trigger }, { trigger: "auto", requestedBy: trigger });
}

// ── trading gate: webhook / strategy signals obey the trading engine's mode ──
setTradingGate(async (raw, source) => {
  if (source === "manual") return "execute"; // you placed it yourself in Risk Manager
  const mode = effectiveMode("trading");
  if (mode === "autonomous") return "execute";
  if (mode === "manual") return "alert";
  const r = await requestAction("trading.execute_signal", { signal: raw, source }, { trigger: "auto", requestedBy: source, idemKey: `sig:${source}:${raw.symbol}:${raw.action}:${raw.price}:${Math.floor(Date.now() / 60000)}` });
  return r.status === "awaiting_approval" ? "approval" : "alert";
});

// ── jobs ─────────────────────────────────────────────────────

registerJob("playbook.run", ({ id }, job) => autoPlaybook(id, job.source || "график"), { engine: "core", concurrency: 2 });
registerJob("shopify.sync", () => syncAllStores(), { engine: "commerce" });
registerJob("fx.refresh", async () => {
  const fx = await refreshFx();
  return fx ? { date: fx.date, source: fx.source, stale: fx.stale, usd: fx.rates.USD } : { error: "няма курсове" };
}, { engine: "core" });
registerJob("competitors.due", async () => {
  if (effectiveMode("intelligence") === "manual") return { skipped: "intelligence в ръчен режим" };
  return checkDueCompetitors();
}, { engine: "intelligence" });

/** Fulfillment scan: paid, unfulfilled orders with linked suppliers → CJ order (or approval request). */
registerJob("fulfillment.scan", async () => {
  if (effectiveMode("fulfillment") === "manual") return { skipped: "fulfillment в ръчен режим" };
  const L = getPolicy().limits.fulfillment;
  const now = Date.now();
  const out = { checked: 0, requested: 0 };
  for (const o of allOrders()) {
    if (o.cancelled || o.supplier?.orderId || o.financial !== "PAID" || !/UNFULFILLED|PARTIALLY/.test(o.fulfillment || "")) continue;
    if (now - Date.parse(o.createdAt) < L.minOrderAgeMin * 60_000) continue; // give the customer time to edit/cancel
    out.checked++;
    const plan = supplierPlan(o);
    if (plan.missing.length || !plan.lines.length || o.moreItems) continue;
    const r = await requestAction("cj.create_order", { storeId: o.storeId, orderId: o.id, orderName: o.name }, { trigger: "auto", requestedBy: "Fulfillment Engine", idemKey: `cj:${o.id}` }).catch((e) => ({ status: "error", reason: e.message }));
    if (r.status !== "skipped") out.requested++;
  }
  return out;
}, { engine: "fulfillment" });

// ── Phase 2: autonomous trading jobs ──
registerJob("trading.discover", async (payload = {}) => {
  if (effectiveMode("trading") === "manual" && payload.trigger !== "user") return { skipped: "Trading Engine е в ръчен режим" };
  return runDiscovery({
    trigger: payload.trigger === "user" ? "user" : "schedule",
    aiGenerate: (args) => generateStrategy(args),
    aiAvailable: () => aiAvailable(),
    propose: (strategyId, market, run) =>
      requestAction("trading.deploy_discovery", { strategyId, name: run.name, symbol: market.symbol, tf: market.tf }, { trigger: "auto", requestedBy: "Strategy Discovery", idemKey: `disc-deploy:${strategyId}` }),
  });
}, { engine: "trading" });
// Business Commander: advances approved missions through the existing engines
const aiOn = () => aiAvailable();
const missionDeps = {
  aiAvailable: aiOn,
  hunt: ({ keywords, by }) => runHunter({ keywords, by }),
  discover: ({ markets, perRun }) =>
    runDiscovery({
      trigger: "user", // the mission was approved by you; the daily/monthly experiment caps still hold
      markets,
      perRun,
      aiGenerate: (args) => generateStrategy(args),
      aiAvailable: () => aiAvailable(),
      propose: null, // the mission's own "deploy_best_strategy" step asks for the deployment
    }),
  brief: () => runWatch({ trigger: "user", forceBrief: true, aiBrief: (ctx) => marketBrief(ctx), aiAvailable: aiOn }),
  script: (productId) => createScript({ productId, template: "pas", durationSec: 20, platform: "tiktok" }, generateVideoScript, checkCompliance),
  landing: (productId) => createLanding({ productId }, generateLandingPage),
  summarize: (prompt) => completeText(prompt, { role: "business analyst writing a short mission report", maxTokens: 1500 }),
  replan: (m, instruction, opts) => proposeRevision(m, instruction, opts),
};
// Decision Center: questions reach you on Telegram/Discord; an answer wakes the step that waits for it
setDecisionNotifier((title, text) => notifyOwner(title, text));
bus.on("decision.answered", ({ missionId, stepId, answer }) => {
  if (!missionId) return;
  // a replan proposal answered in the Decision Center / Telegram
  if (String(stepId || "").startsWith("revision:")) {
    const m = getMission(missionId);
    if (m?.data.revision && `revision:${m.data.revision.at}` === stepId && !answer?.dismissed) {
      try {
        decideRevision(missionId, answer.option === "yes", answer.by || "ти");
      } catch (err) {
        log("warn", "core", `Нов план: ${err.message}`);
      }
    }
  }
  wakeStep(missionId, stepId);
  enqueue("mission.advance", { id: missionId, trigger: "user" }, { idemKey: `decision-wake:${missionId}:${stepId}:${Math.floor(Date.now() / 2000)}`, source: "твой отговор", maxAttempts: 1 });
});
bus.on("mission.recur", ({ id }) => {
  try {
    recurMission(id);
  } catch (err) {
    log("warn", "core", `Повторение на мисия: ${err.message}`);
  }
});
// "tell me more": the mission explains its question with what it knows (AI when available)
bus.on("decision.moreinfo", async ({ id, question }) => {
  const d = getDecision(id);
  const m = d?.mission_id ? getMission(d.mission_id) : null;
  if (!m || !aiAvailable()) return;
  try {
    const text = await completeText(`The founder asked for more information before answering a question from a business mission. Explain briefly in Bulgarian (3-5 sentences) what each option means for the mission, using only these facts.\nQuestion: ${d.title}\nOptions: ${d.options.map((o) => o.label).join(" | ") || "(free answer)"}\nFounder's follow-up: ${question || "(none)"}\nMission goal: ${m.goal}\nProgress: ${m.plan.steps.map((s) => `${s.title} [${s.state}]`).join("; ")}`, { role: "mission analyst", maxTokens: 800, noCache: true });
    addNote(id, `Обяснение: ${text}`);
    bus.emit("decisions.changed");
  } catch (err) {
    addNote(id, `(AI не можа да обясни: ${err.message})`);
  }
});
registerJob("mission.advance", (payload = {}) => advanceMissions({ deps: missionDeps, only: payload.id || null, force: Boolean(payload.id) }), { engine: "core" });
let missionKick;
for (const ev of ["approvals.changed", "launch.changed"]) {
  bus.on(ev, () => {
    clearTimeout(missionKick);
    missionKick = setTimeout(() => {
      nudgeWaiting();
      enqueue("mission.advance", {}, { idemKey: `mission-kick:${Math.floor(Date.now() / 10000)}`, source: "събитие" });
    }, 3000);
  });
}

// Production Validation: read-only checks against the real accounts; a check that turns red alerts you
export const validationDeps = { probeAi: () => probeAi(), voiceStatus: () => voiceStatus({ withRemote: true }) };
registerJob("system.validate", async (payload = {}) => {
  const rep = await runValidation({ deps: validationDeps, trigger: payload.trigger || "график" });
  if (rep.regressions?.length) {
    const lines = rep.regressions.map((x) => `• ${x.title}: ${x.detail}`).join("\n");
    notifyOwner("⚠ NEXORA · Production Validation", `Нови проблеми:\n${lines}`).catch?.(() => {});
    for (const x of rep.regressions) {
      const title = `Проверка: ${x.title} — ${x.detail}`.slice(0, 180);
      if (!listTasks().some((t) => t.status !== "done" && t.title === title)) addTask({ title, dept: "security", priority: "high", createdBy: "Production Validation" });
    }
  }
  return { ...rep.totals, regressions: rep.regressions?.length ?? 0 };
}, { engine: "core" });

registerJob("lab.validate", ({ strategyId, src }) => validateStrategy(strategyId, src), { engine: "trading" });
registerJob("trading.runner", async () => {
  // MANUAL = nothing automatic; ASSISTED/AUTONOMOUS are applied per signal by the trading gate
  if (effectiveMode("trading") === "manual") return { skipped: "Trading Engine е в ръчен режим или спрян" };
  return runnerTick();
}, { engine: "trading" });
registerJob("trading.reconcile", () => reconcile(), { engine: "trading" });
registerJob("trading.scan", async () => (effectiveMode("trading") === "manual" ? { skipped: "ръчен режим" } : scanMarkets()), { engine: "trading" });
registerJob("calendar.refresh", () => refreshCalendar(), { engine: "trading" });
// Portfolio Manager + Health Monitor: pausing a strategy only reduces risk, so it runs in every mode
registerJob("trading.portfolio", (payload = {}) => runPortfolio({ trigger: payload.trigger === "user" ? "user" : "schedule" }), { engine: "trading" });
setRiskScaler((name) => riskScaleFor(name));
// Market Watch only reads: it runs in every mode, the AI part is limited by its own daily cap and the AI budget
registerJob(
  "trading.watch",
  (payload = {}) =>
    runWatch({
      trigger: payload.trigger === "user" ? "user" : "schedule",
      forceBrief: Boolean(payload.forceBrief),
      aiBrief: (ctx) => marketBrief(ctx),
      aiAvailable: () => aiAvailable(),
      notify: (title, text) => notifyOwner(title, text),
    }),
  { engine: "trading" },
);

// ── emergency hooks ──
onEmergencyStop(async ({ closePositions }) => {
  updateRiskConfig({ halted: true });
  let msg = "търговията е спряна (kill switch)";
  if (closePositions && mt5Status().connected) {
    queueCloseAll("emergency");
    msg += " · MT5: затваряне на всички NEXORA позиции";
  }
  return msg;
});
bus.on("emergency", ({ active, reason }) => notifyOwner(active ? "🛑 NEXORA · EMERGENCY STOP" : "▶ NEXORA · Autopilot възобновен", active ? `${reason}\nВсички автоматични действия са спрени, търговията е спряна.` : "Търговията остава спряна до ръчно включване в Risk Manager."));
bus.on("approval.new", (a) => notifyOwner("✋ NEXORA · Нужно е одобрение", `${a.title}\n${a.details?.reason ?? ""}\nОдобри в Autopilot или с /approve ${a.id} в Telegram.`));

// An external action whose outcome after a crash is unknown → a task and a message to you (it is never retried on its own)
bus.on("action.unknown", ({ title }) => {
  addTask({ title: `Провери ръчно след срив: ${title}`.slice(0, 180), dept: "core", priority: "high", createdBy: "Autopilot" });
  notifyOwner("⚠ NEXORA · Неизвестен изход след срив", `${title}\nНе се повтаря автоматично. Провери във външната система и избери в Autopilot › Одобрения: „изпълнено е“ или „повтори“.`);
});

// AI spending goes into the budget ledger
bus.on("ai.spend", (usd) => recordSpend("ai_usd", usd, "claude", "AI токени"));

// ── default schedules (seeded once; your changes are kept) ──
export function initAutopilot() {
  ensureSchedule({ id: "sys:shopify-sync", label: "Синхронизация на Shopify", engine: "commerce", jobType: "shopify.sync", kind: "interval", everyMin: 5, enabled: true, system: true });
  ensureSchedule({ id: "sys:competitors", label: "Проверка на конкурентите", engine: "intelligence", jobType: "competitors.due", kind: "interval", everyMin: 15, enabled: true, system: true });
  ensureSchedule({ id: "sys:runner", label: "Strategy Runner (затворени свещи)", engine: "trading", jobType: "trading.runner", kind: "interval", everyMin: 1, enabled: true, system: true });
  ensureSchedule({ id: "sys:reconcile", label: "Сверка на позициите", engine: "trading", jobType: "trading.reconcile", kind: "interval", everyMin: 5, enabled: true, system: true });
  ensureSchedule({ id: "sys:scanner", label: "Пазарен скенер", engine: "trading", jobType: "trading.scan", kind: "interval", everyMin: 15, enabled: true, system: true });
  ensureSchedule({ id: "sys:calendar", label: "Икономически календар", engine: "trading", jobType: "calendar.refresh", kind: "interval", everyMin: 60, enabled: true, system: true });
  ensureSchedule({ id: "sys:portfolio", label: "Portfolio Manager и Health Monitor", engine: "trading", jobType: "trading.portfolio", kind: "interval", everyMin: 15, enabled: true, system: true });
  ensureSchedule({ id: "sys:validate", label: "Production Validation", engine: "core", jobType: "system.validate", kind: "daily", time: "06:40", enabled: true, system: true });
  ensureSchedule({ id: "sys:missions", label: "Business Commander (мисии)", engine: "core", jobType: "mission.advance", kind: "interval", everyMin: 10, enabled: true, system: true });
  ensureSchedule({ id: "sys:watch", label: "Nexora Market Watch", engine: "trading", jobType: "trading.watch", kind: "interval", everyMin: 15, enabled: true, system: true });
  ensureSchedule({ id: "sys:fulfillment", label: "Сканиране на поръчки за изпълнение", engine: "fulfillment", jobType: "fulfillment.scan", kind: "interval", everyMin: 10, enabled: true, system: true });
  ensureSchedule({ id: "sys:discovery", label: "Strategy Discovery (изследване)", engine: "trading", jobType: "trading.discover", kind: "interval", everyMin: 240, enabled: true, system: true });
  ensureSchedule({ id: "sys:fx", label: "Валутни курсове (ЕЦБ)", engine: "core", jobType: "fx.refresh", kind: "interval", everyMin: 360, enabled: true, system: true });
  initCommerceAutopilot();
  initAdsAutopilot();
  // migrate playbook schedules from the old in-memory scheduler (agents.json) once
  if (!kvGet("migrated.agentSchedules", false)) {
    const old = jsonFile("agents.json", { schedules: [] }).get().schedules || [];
    for (const s of old) setPlaybookSchedule(s);
    kvSet("migrated.agentSchedules", true);
  }
  // plugins you enabled (Контрол › Модули) — each with only the permissions its manifest declares
  loadPlugins({ addTask, notify: (t, x) => notifyOwner(t, x), aiText: (p) => completeText(p, { noCache: true }), requestAction }).catch((e) => log("warn", "plugins", e.message));
  startQueue();
  enqueue("fx.refresh", {}, { idemKey: `boot:fx:${Math.floor(Date.now() / 60000)}`, source: "старт" });
  enqueue("shopify.sync", {}, { idemKey: `boot:shopify:${Math.floor(Date.now() / 60000)}`, source: "старт" });
  enqueue("calendar.refresh", {}, { idemKey: `boot:calendar:${Math.floor(Date.now() / 60000)}`, source: "старт" });
  log("ok", "autopilot", `Autopilot: глобален режим ${getPolicy().globalMode}${getPolicy().emergency.active ? " · EMERGENCY STOP АКТИВЕН" : ""}`);
}

export function setPlaybookSchedule({ playbook, time, days, enabled }) {
  const pb = PLAYBOOKS.find((p) => p.id === playbook);
  if (!pb) throw new Error("Няма такъв playbook.");
  if (!/^\d\d:\d\d$/.test(time)) throw new Error("Час във формат ЧЧ:ММ.");
  return upsertSchedule({ id: `pb:${playbook}`, label: pb.name, engine: DEPT_ENGINE[pb.dept] || "core", jobType: "playbook.run", payload: { id: playbook }, kind: "daily", time, days: days?.length ? days.map(Number) : [0, 1, 2, 3, 4, 5, 6], enabled: Boolean(enabled) });
}
export const playbookSchedules = () => listSchedules().filter((s) => s.job_type === "playbook.run").map((s) => ({ playbook: s.payload.id, time: s.time, days: s.days, enabled: s.enabled }));
