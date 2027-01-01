// AI МРЕЖА — departments of agents with roles, real playbooks (multi-step work handed from agent to agent),
// a live "communication between agents" feed and a scheduler. Every message in the feed is a real event:
// a playbook step, a department chat, or something that actually happened in NEXORA.
import crypto from "node:crypto";
import { jsonFile } from "./jsonfile.js";
import { bus, log, recentActivity } from "./bus.js";
import { aiEnabled } from "./config.js";
import { askAgent, completeText, estimateProduct, writeProductCopy, analyzeTrends, aiStatus } from "./ai.js";
import { getDiscordState, notify as discordNotify } from "./discord-bot.js";
import { tradingState } from "./trading/engine.js";
import { getRiskConfig } from "./trading/risk.js";
import { mt5Status } from "./trading/mt5.js";
import { listProducts, patchProduct } from "./commerce/products.js";
import { listStores, allOrders } from "./commerce/shopify.js";
import { cjStatus } from "./commerce/suppliers.js";
import { listCompetitors, checkCompetitor, trendSignals, competitorEvents } from "./commerce/competitors.js";
import { profitReport } from "./commerce/insights.js";
import { pipelineSummary } from "./store.js";
import { addTask, listTasks, todayStats } from "./tasks.js";
import { remember } from "./brain.js";
import { withActor } from "./core/memory.js";
import { auditSummary, auditEvents } from "./audit.js";

let telegramSend = null; // set by telegram.js
export const setTelegramSender = (fn) => (telegramSend = fn);

/** Notify the owner everywhere that is connected (Discord channel + Telegram). Never throws. */
export async function notifyOwner(title, text) {
  await Promise.allSettled([discordNotify(title, text), telegramSend ? telegramSend(`${title}\n${text}`) : null]);
}
/** Notify only on the chosen channels ("telegram", "discord"). Never throws. */
export async function notifyVia(channels, title, text) {
  await Promise.allSettled([channels.includes("discord") ? discordNotify(title, text) : null, channels.includes("telegram") && telegramSend ? telegramSend(`${title}\n${text}`) : null]);
}

// ── departments & agents ─────────────────────────────────────

// Agent permissions: every department reads, but only some may act (and only through their own tools).
const READ_TOOLS = ["get_datetime", "get_system_status", "discord_overview", "discord_read_channel", "crm_list_leads", "trading_status", "trading_journal", "trading_position_size", "trading_strategies", "commerce_products", "commerce_profit", "commerce_store_report", "commerce_orders", "commerce_competitors", "tasks_list", "brain_search", "web_search", "web_open", "research_status", "source_verify", "trading_live_quote", "trading_analyze", "trading_market_scan", "trading_calendar", "business_overview", "prospects_list", "source_reliability"];
export const DEPT_TOOLS = {
  assistant: [...READ_TOOLS, "deep_research", "prospects_find", "prospect_analyze", "workflow_propose", "tasks_add", "tasks_update", "brain_remember", "memory_propose_rule", "mission_propose", "discord_send_message", "crm_add_lead", "crm_update_lead", "agents_run_playbook"],
  trading: [...READ_TOOLS, "deep_research", "tasks_add", "tasks_update", "brain_remember", "memory_propose_rule"],
  commerce: [...READ_TOOLS, "deep_research", "tasks_add", "tasks_update", "brain_remember", "memory_propose_rule"],
  intel: [...READ_TOOLS, "deep_research", "prospects_find", "prospect_analyze", "tasks_add", "brain_remember", "memory_propose_rule"],
  marketing: [...READ_TOOLS, "deep_research", "prospects_find", "prospect_analyze", "tasks_add", "brain_remember", "memory_propose_rule"],
  support: [...READ_TOOLS, "tasks_add", "tasks_update"],
  finance: [...READ_TOOLS, "tasks_add", "brain_remember", "memory_propose_rule"],
  security: [...READ_TOOLS, "tasks_add"],
};

export const DEPARTMENTS = [
  { id: "assistant", name: "Личен асистент", color: "#22d3ee", roles: ["Секретар", "Планировчик", "Писател", "Брифинг"], links: ["claude", "discord", "telegram"],
    mission: "You are the founder's personal assistant team: plan the day, keep tasks moving, write messages and briefings, and remember decisions in the brain." },
  { id: "trading", name: "Trading", color: "#f59e0b", roles: ["Пазарен анализатор", "Риск мениджър", "Сигнален ревюър", "Коуч", "Изпълнител"], links: ["tradingview", "mt5", "binance"],
    mission: "You are the trading desk: market analysis, risk control and journal coaching. You never place or size trades yourself — the risk engine does. Paper or demo only." },
  { id: "commerce", name: "Магазини", color: "#34d399", roles: ["Скаут", "Оценител", "Снабдител", "Копирайтър", "QA", "Оператор поръчки"], links: ["shopify", "cj"],
    mission: "You are the e-commerce team: find and score products, source them, write copy, check quality and keep orders flowing." },
  { id: "intel", name: "Разузнаване", color: "#8b5cf6", roles: ["Наблюдател", "Трендолог", "Анализатор", "Мениджър"], links: ["shopify"],
    mission: "You are market intelligence: watch competitors, spot trends early and turn them into concrete tasks." },
  { id: "marketing", name: "Маркетинг", color: "#ec4899", roles: ["Стратег", "Писател", "Креативен директор", "QA"], links: ["claude"],
    mission: "You are marketing: content plans, ad angles and creative briefs for the products in research and in the store. No false claims." },
  { id: "support", name: "Обслужване", color: "#3b82f6", roles: ["Диспечер", "Агент поддръжка", "Ескалация"], links: ["shopify", "cj"],
    mission: "You are customer support operations: watch for late or stuck orders, draft replies and escalate what needs a human." },
  { id: "finance", name: "Финанси", color: "#a3e635", roles: ["Счетоводител", "Анализатор", "Контрольор"], links: ["shopify", "mt5"],
    mission: "You are finance: combine trading, e-commerce, client pipeline and AI costs into clear numbers and flag risks." },
  { id: "security", name: "Защита", color: "#f43f5e", roles: ["Пазач", "Одитор"], links: [],
    mission: "You are security: review the audit log and the configuration, and flag anything risky in plain words." },
];

export function integrationsStatus() {
  const d = getDiscordState();
  const m = mt5Status();
  const tv = tradingState().signals.find((s) => s.source === "tradingview");
  const stores = listStores();
  return [
    { id: "claude", name: "Claude AI", on: aiEnabled() },
    { id: "discord", name: "Discord", on: d.status === "online" },
    { id: "telegram", name: "Telegram", on: Boolean(telegramSend) && telegramReady() },
    { id: "shopify", name: "Shopify", on: stores.some((s) => s.status === "ok") },
    { id: "cj", name: "CJ Dropshipping", on: cjStatus().connected },
    { id: "mt5", name: "MetaTrader 5", on: m.connected },
    { id: "tradingview", name: "TradingView", on: Boolean(tv && Date.now() - tv.ts < 7 * 86400_000) },
    { id: "binance", name: "Binance данни", on: true },
  ];
}
let telegramReady = () => false;
export const setTelegramReady = (fn) => (telegramReady = fn);

// ── live feed ────────────────────────────────────────────────

const store = jsonFile("agents.json", { feed: [], schedules: [], runs: [] });
const deptStats = new Map(DEPARTMENTS.map((d) => [d.id, { lastAt: 0, lastText: "", buckets: new Array(30).fill(0) }]));
const running = new Map(); // dept → playbook id

function bucketIndex(ts) {
  return Math.floor(ts / 60000);
}
let lastBucket = bucketIndex(Date.now());
function rollBuckets() {
  const now = bucketIndex(Date.now());
  const shift = Math.min(30, now - lastBucket);
  if (shift > 0) {
    for (const s of deptStats.values()) s.buckets = [...s.buckets.slice(shift), ...new Array(shift).fill(0)];
    lastBucket = now;
  }
}

export function pushFeed(msg) {
  rollBuckets();
  const m = { id: crypto.randomUUID().slice(0, 8), ts: Date.now(), ...msg, text: String(msg.text).slice(0, 400) };
  const st = store.get();
  st.feed.push(m);
  if (st.feed.length > 400) st.feed.splice(0, st.feed.length - 400);
  const s = deptStats.get(m.dept);
  if (s) {
    s.lastAt = m.ts;
    s.lastText = `${m.from} → ${m.to}: ${m.text}`;
    s.buckets[s.buckets.length - 1]++;
  }
  bus.emit("agents.feed", m);
  clearTimeout(pushFeed.t);
  pushFeed.t = setTimeout(() => store.save(), 1000);
  return m;
}
bus.on("agents.msg", (m) => pushFeed(m));

// Real NEXORA activity → who in the network did it.
const SOURCE_MAP = {
  trading: ["trading", "Изпълнител", "Дневник"],
  risk: ["trading", "Риск мениджър", "Правила"],
  backtest: ["trading", "Пазарен анализатор", "Бектест"],
  bots: ["trading", "Изпълнител", "Ботове"],
  webhook: ["trading", "Сигнален ревюър", "Webhook"],
  mt5: ["trading", "Изпълнител", "MT5"],
  shopify: ["commerce", "Оператор поръчки", "Shopify"],
  suppliers: ["commerce", "Снабдител", "CJ"],
  commerce: ["commerce", "Оценител", "Research"],
  competitors: ["intel", "Наблюдател", "Конкуренти"],
  crm: ["assistant", "Секретар", "CRM"],
  discord: ["assistant", "Секретар", "Discord"],
  telegram: ["assistant", "Секретар", "Telegram"],
  tasks: ["assistant", "Планировчик", "Задачи"],
};
bus.on("log", (e) => {
  const map = SOURCE_MAP[e.source];
  if (!map) return;
  pushFeed({ dept: map[0], from: map[1], to: map[2], text: e.message, real: true });
});
bus.on("audit", (e) => pushFeed({ dept: "security", from: "Пазач", to: "Одит", text: e.message }));

export function networkState() {
  rollBuckets();
  const ai = aiEnabled();
  return {
    departments: DEPARTMENTS.map((d) => {
      const s = deptStats.get(d.id);
      return {
        id: d.id, name: d.name, color: d.color, roles: d.roles, links: d.links,
        status: running.has(d.id) ? "working" : ai ? "online" : "local",
        running: running.get(d.id) ?? null,
        lastAt: s.lastAt, lastText: s.lastText, activity: s.buckets,
        playbooks: PLAYBOOKS.filter((p) => p.dept === d.id).map(({ id, name, description, usesAi }) => ({ id, name, description, usesAi })),
      };
    }),
    agents: DEPARTMENTS.reduce((n, d) => n + d.roles.length, 0),
    integrations: integrationsStatus(),
    feed: store.get().feed.slice(-120).reverse(),
    schedules: [], // filled by agents-api from the persistent queue
    runs: store.get().runs.slice(-30).reverse(),
  };
}

// ── playbooks ────────────────────────────────────────────────

function ctxFor(dept, playbook) {
  const say = (from, to, text) => pushFeed({ dept, from, to, text, playbook: playbook.id });
  const ai = async (role, prompt, opts) => {
    if (!aiEnabled()) {
      say(role, "AI", "пропуснато — няма ANTHROPIC_API_KEY");
      return null;
    }
    return completeText(prompt, { role, ...opts });
  };
  return { say, ai };
}

export const PLAYBOOKS = [
  {
    id: "intel.morning", dept: "intel", name: "Сутрешно разузнаване", usesAi: true,
    description: "Проверява конкурентите, намира трендове, AI оценява възможностите и създава задачи.",
    async run({ say }) {
      const comps = listCompetitors();
      if (!comps.length) {
        say("Наблюдател", "Мениджър", "няма конкуренти за следене — добави ги в Competitors");
        return "Няма конкуренти.";
      }
      let added = 0, price = 0;
      for (const c of comps) {
        if (c.lastCheck && Date.now() - c.lastCheck < 3600_000) continue; // polite: max once an hour
        try {
          const r = await checkCompetitor(c.id);
          added += r.changes.added;
          price += r.changes.price;
        } catch (err) {
          say("Наблюдател", "Мениджър", `${c.name}: ${err.message}`);
        }
      }
      say("Наблюдател", "Трендолог", `провери ${comps.length} магазина · +${added} нови продукта · ${price} промени в цени`);
      const t = trendSignals({ days: 30 });
      say("Трендолог", "Анализатор", t.signals.length ? `сигнали: ${t.signals.slice(0, 5).map((s) => `${s.term} (${s.stores.length} маг.)`).join(", ")}` : "няма повтарящи се продукти при няколко магазина");
      if (!aiEnabled() || (!t.signals.length && !t.recentLaunches.length)) return "Разузнаването приключи без AI анализ.";
      const brief = await analyzeTrends(t);
      say("Анализатор", "Мениджър", brief.summary);
      for (const o of brief.opportunities.slice(0, 2)) {
        addTask({ title: `Провери продукт: ${o.product}`, notes: `${o.why}\nЪгъл: ${o.angle}\nРиск: ${o.risk}`, dept: "commerce", createdBy: "Разузнаване" });
      }
      remember("ideas", `Разузнаване: ${brief.opportunities.map((o) => o.product).join(", ") || "няма"} — ${brief.summary.slice(0, 300)}`, "Разузнаване");
      say("Мениджър", "Магазини", `създадох ${Math.min(2, brief.opportunities.length)} задачи за проверка на продукти`);
      return brief.summary;
    },
  },
  {
    id: "commerce.prepare", dept: "commerce", name: "Подготви продукт", usesAi: true,
    description: "Взима най-добрия продукт без текстове: AI оценка → копирайтинг → QA проверка за неверни твърдения.",
    async run({ say, ai }, input = {}) {
      const products = listProducts();
      const p = (input.productId && products.find((x) => x.id === input.productId)) || [...products].filter((x) => !x.copy && x.verdict !== "skip").sort((a, b) => b.score - a.score)[0];
      if (!p) {
        say("Скаут", "Оценител", "няма продукт за подготовка (всички имат текстове или са за пропускане)");
        return "Няма продукт за подготовка.";
      }
      say("Скаут", "Оценител", `избрах „${p.name}“ · score ${p.score}`);
      if (!aiEnabled()) {
        say("Оценител", "Копирайтър", "пропуснато — няма ANTHROPIC_API_KEY");
        return "Нужен е AI ключ.";
      }
      if (!p.ai) {
        const est = await estimateProduct(p);
        say("Оценител", "Копирайтър", `аудитория: ${est.targetAudience} · ъгли: ${est.angles.join("; ")}`);
        p.ai = est;
      }
      const copy = await writeProductCopy(p);
      patchProduct(p.id, { copy: { ...copy, createdAt: Date.now() } });
      bus.emit("products.changed");
      say("Копирайтър", "QA", `заглавие: ${copy.title} · ${copy.adHooks.length} hooks · ${copy.imagePrompts?.length ?? 0} промпта за изображения`);
      const qa = await ai("QA editor checking e-commerce copy for unsupported claims (medical, earnings, guarantees), fake scarcity and fake reviews.", `Review this product copy. Reply in Bulgarian in at most 4 short lines: verdict OK or ПРОМЕНИ, and what exactly to change.\n\n${JSON.stringify(copy)}`);
      if (qa) say("QA", "Оператор поръчки", qa);
      return `Готово: ${p.name}`;
    },
  },
  {
    id: "trading.review", dept: "trading", name: "Дневен преглед на търговията", usesAi: true,
    description: "Риск мениджърът проверява лимитите, коучът анализира дневника и записва 3 правила в Мозъка.",
    async run({ say, ai }) {
      const t = tradingState();
      const a = t.account, s = t.stats, cfg = getRiskConfig();
      const dailyUse = a.dailyLimit ? Math.round(((a.dailyLoss + a.openRisk) / a.dailyLimit) * 100) : 0;
      say("Риск мениджър", "Коуч", `${t.venue === "mt5" ? "MT5 демо" : "paper"} · equity ${a.equity} · днес ${a.todayPnl} · дневен лимит използван ${dailyUse}% · ${a.positions.length} позиции${cfg.halted ? " · ТЪРГОВИЯТА Е СПРЯНА" : ""}`);
      if (dailyUse >= 70) addTask({ title: `Близо до дневния лимит (${dailyUse}%) — без нови сделки днес`, dept: "trading", priority: "high", createdBy: "Риск мениджър" });
      if (s.trades < 3) {
        say("Коуч", "Риск мениджър", `само ${s.trades} сделки в дневника — твърде малко за изводи`);
        return "Малко данни.";
      }
      const advice = await ai("trading coach", `Journal stats: ${JSON.stringify(s)}\nLast trades: ${JSON.stringify(t.trades.slice(0, 25).map(({ symbol, side, pnl, r, reason, strategy, tags, notes, closedAt }) => ({ symbol, side, pnl, r, reason, strategy, tags, notes, at: new Date(closedAt).toISOString().slice(0, 16) })))}\n\nIn Bulgarian: the 2 most important patterns you see, then exactly 3 short concrete rules to follow next week. No financial advice about markets, only process. Max 8 lines.`, { effort: "medium" });
      if (!advice) return "Без AI анализ.";
      say("Коуч", "Мозъкът", advice.split("\n").filter(Boolean).slice(0, 2).join(" "));
      remember("trading-journal", advice.replace(/\n+/g, " · "), "Коуч");
      return advice;
    },
  },
  {
    id: "finance.report", dept: "finance", name: "Финансов отчет", usesAi: true,
    description: "Счетоводителят събира трейдинг, магазини, клиенти и AI разходи; анализаторът пише кратък отчет и го праща в Discord/Telegram.",
    async run({ say, ai }) {
      const t = tradingState();
      const c = profitReport({ days: 7 });
      const p = pipelineSummary();
      const u = aiStatus().usage;
      const facts = {
        trading: { venue: t.venue, equity: t.account.equity, start: t.account.startingBalance, netPnl: t.stats.netPnl, trades: t.stats.trades, winRate: t.stats.winRate },
        commerce7d: { orders: c.orders, revenue: c.revenue, profit: c.profit, adSpend: c.adSpend, roas: c.roas, currency: c.currency },
        clients: { open: p.openValue, won: p.wonValue, leads: p.total },
        aiCostUsd: u.estCostUsd,
      };
      say("Счетоводител", "Анализатор", `trading ${facts.trading.netPnl} · магазин 7д ${c.revenue} оборот / ${c.profit} печалба · клиенти €${p.openValue} отворени · AI $${u.estCostUsd}`);
      const text = (await ai("finance analyst", `Weekly numbers: ${JSON.stringify(facts)}\n\nWrite a short weekly finance report in Bulgarian (max 8 lines): what went well, what is a risk, one action for next week. Paper/demo trading is simulated money — say so.`)) || `Trading: ${facts.trading.netPnl} (${facts.trading.venue}) · Магазин 7д: ${c.revenue} оборот, ${c.profit} печалба · Клиенти: €${p.openValue} отворени, €${p.wonValue} спечелени · AI: $${u.estCostUsd}`;
      say("Анализатор", "Контрольор", text.split("\n")[0]);
      await notifyOwner("📊 NEXORA · Финансов отчет", text);
      remember("reports", text.replace(/\n+/g, " · "), "Финанси");
      return text;
    },
  },
  {
    id: "assistant.briefing", dept: "assistant", name: "Дневен брифинг", usesAi: true,
    description: "Секретарят събира задачи, поръчки, търговия, конкуренти и сигурност; брифингът отива в Telegram/Discord.",
    async run({ say, ai }) {
      const tasks = listTasks().filter((t) => t.status !== "done");
      const ts = todayStats();
      const orders = allOrders().filter((o) => !o.cancelled && /UNFULFILLED|PARTIALLY/.test(o.fulfillment || ""));
      const t = tradingState();
      const ev = competitorEvents(30).filter((e) => Date.now() - e.ts < 86400_000);
      const sec = auditSummary(24);
      const facts = {
        tasksToday: `${ts.done}/${ts.total}`,
        openTasks: tasks.slice(0, 10).map((x) => `${x.title} [${x.dept}${x.priority === "high" ? ", спешно" : ""}]`),
        unfulfilledOrders: orders.length,
        trading: { venue: t.venue, todayPnl: t.account.todayPnl, openPositions: t.account.positions.length, halted: t.account.halted },
        competitorChanges24h: ev.length,
        securityAlerts24h: sec.alerts,
      };
      say("Секретар", "Писател", `задачи ${facts.tasksToday} · ${orders.length} поръчки за изпълнение · ${ev.length} промени при конкуренти · ${sec.alerts} алармени събития`);
      const text = (await ai("personal assistant writing a morning briefing", `Facts: ${JSON.stringify(facts)}\n\nWrite a short, friendly morning briefing in Bulgarian for the founder (address as шефе once): top 3 priorities for today, then one line each for trading, store and security. Max 9 lines.`)) || `Задачи днес: ${facts.tasksToday}\nПоръчки за изпълнение: ${orders.length}\nTrading (${t.venue}): днес ${t.account.todayPnl}, позиции ${t.account.positions.length}\nКонкуренти: ${ev.length} промени за 24 ч.\nСигурност: ${sec.alerts} аларми`;
      say("Брифинг", "Telegram", text.split("\n")[0]);
      await notifyOwner("☀️ NEXORA · Брифинг", text);
      return text;
    },
  },
  {
    id: "marketing.plan", dept: "marketing", name: "Контент план за седмицата", usesAi: true,
    description: "Стратегът прави план за постове/реклами за топ продуктите, QA го проверява, планът се записва в Мозъка и става задачи.",
    async run({ say, ai }) {
      const top = [...listProducts()].sort((a, b) => b.score - a.score).slice(0, 3);
      if (!top.length) {
        say("Стратег", "Писател", "няма продукти в Research");
        return "Няма продукти.";
      }
      say("Стратег", "Писател", `фокус: ${top.map((p) => p.name).join(", ")}`);
      const plan = await ai("social media and performance marketing strategist", `Products: ${JSON.stringify(top.map((p) => ({ name: p.name, price: p.sellPrice, audience: p.ai?.targetAudience, angles: p.ai?.angles, hooks: p.copy?.adHooks?.slice(0, 2) })))}\n\nIn Bulgarian: a 7-day content plan (one line per day: platform, format, hook, product). Then 2 ad test ideas. No false claims. Max 12 lines.`, { effort: "medium" });
      if (!plan) return "Нужен е AI ключ.";
      say("Писател", "QA", plan.split("\n").filter(Boolean)[0]);
      remember("content", plan.replace(/\n+/g, " · "), "Маркетинг");
      addTask({ title: "Заснеми/създай съдържанието от седмичния план", notes: plan, dept: "marketing", createdBy: "Маркетинг" });
      say("QA", "Планировчик", "планът е записан в Мозъка и добавен като задача");
      return plan;
    },
  },
  {
    id: "support.sweep", dept: "support", name: "Проверка на забавени поръчки", usesAi: false,
    description: "Диспечерът намира неизпълнени поръчки над 2 дни и CJ поръчки без tracking над 5 дни и създава задачи.",
    async run({ say }) {
      const now = Date.now();
      const orders = allOrders().filter((o) => !o.cancelled);
      const late = orders.filter((o) => /UNFULFILLED|PARTIALLY/.test(o.fulfillment || "") && !o.supplier?.orderId && now - Date.parse(o.createdAt) > 2 * 86400_000);
      const noTrack = orders.filter((o) => o.supplier?.orderId && !o.supplier?.trackNumber && now - (o.supplier.createdAt || now) > 5 * 86400_000);
      say("Диспечер", "Ескалация", `${late.length} неизпълнени над 2 дни · ${noTrack.length} при доставчик без tracking над 5 дни`);
      const open = new Set(listTasks().filter((t) => t.status !== "done").map((t) => t.title));
      for (const o of late.slice(0, 5)) {
        const title = `Изпрати ${o.name} към доставчик (${o.storeName})`;
        if (!open.has(title)) addTask({ title, dept: "commerce", priority: "high", createdBy: "Обслужване" });
      }
      for (const o of noTrack.slice(0, 5)) {
        const title = `Провери CJ поръчка ${o.supplier.orderId} за ${o.name} — няма tracking`;
        if (!open.has(title)) addTask({ title, dept: "support", priority: "high", createdBy: "Обслужване" });
      }
      if (late.length + noTrack.length) say("Ескалация", "Планировчик", "създадох задачи за забавените поръчки");
      return `${late.length} забавени · ${noTrack.length} без tracking`;
    },
  },
  {
    id: "security.audit", dept: "security", name: "Проверка на сигурността", usesAi: false,
    description: "Пазачът преглежда неуспешните опити за достъп и настройките; проблемите стават задачи.",
    async run({ say }) {
      const sum = auditSummary(24);
      const ev = auditEvents(50).filter((e) => Date.now() - e.ts < 86400_000 && e.level !== "info");
      say("Пазач", "Одитор", `24 ч.: ${sum.total} събития · ${sum.warns} предупреждения · ${sum.alerts} аларми`);
      const issues = [];
      const kinds = {};
      for (const e of ev) kinds[e.kind] = (kinds[e.kind] || 0) + 1;
      for (const [k, n] of Object.entries(kinds)) if (n >= 5) issues.push(`${n}× ${k} за 24 ч. — някой опитва достъп с грешен ключ`);
      const m = mt5Status();
      if (m.account && m.account.tradeMode !== "demo") issues.push("MT5 е на акаунт, който не е демо (мостът няма да търгува)");
      say("Одитор", "Мозъкът", issues.length ? issues.join(" · ") : "няма проблеми");
      for (const i of issues) addTask({ title: `Сигурност: ${i}`, dept: "security", priority: "high", createdBy: "Защита" });
      return issues.length ? issues.join("\n") : "Няма проблеми.";
    },
  },
];

export async function runPlaybook(id, input = {}, trigger = "ръчно") {
  const pb = PLAYBOOKS.find((p) => p.id === id);
  if (!pb) throw new Error("Няма такъв playbook.");
  if (running.has(pb.dept)) throw new Error(`${DEPARTMENTS.find((d) => d.id === pb.dept).name} вече работи по „${running.get(pb.dept)}“.`);
  running.set(pb.dept, pb.name);
  bus.emit("agents.state");
  const ctx = ctxFor(pb.dept, pb);
  ctx.say("Мозъкът", DEPARTMENTS.find((d) => d.id === pb.dept).name, `старт: ${pb.name} (${trigger})`);
  const run = { id: crypto.randomUUID().slice(0, 8), playbook: id, name: pb.name, dept: pb.dept, trigger, startedAt: Date.now() };
  try {
    run.result = String((await pb.run(ctx, input)) ?? "").slice(0, 3000);
    run.ok = true;
  } catch (err) {
    run.ok = false;
    run.result = err.message;
    ctx.say("Мозъкът", "Защита", `грешка: ${err.message}`);
    log("warn", "agents", `${pb.name}: ${err.message}`);
  } finally {
    running.delete(pb.dept);
    run.finishedAt = Date.now();
    store.get().runs.push(run);
    if (store.get().runs.length > 200) store.get().runs.shift();
    store.save();
    bus.emit("agents.state");
  }
  return run;
}

// ── department chat ──────────────────────────────────────────

const chats = new Map(); // dept → message history
export async function chatWithDepartment(deptId, text) {
  const d = DEPARTMENTS.find((x) => x.id === deptId);
  if (!d) throw new Error("Няма такъв отдел.");
  if (!chats.has(deptId)) chats.set(deptId, []);
  pushFeed({ dept: deptId, from: "Ти", to: d.name, text });
  running.set(deptId, "разговор");
  bus.emit("agents.state");
  try {
    const actor = { id: `dept-${deptId}`, name: d.name, owner: false, dept: deptId, memoryScope: "global" };
    const answer = await withActor(actor, () => askAgent({
      text,
      history: chats.get(deptId),
      label: d.name,
      allow: new Set(DEPT_TOOLS[deptId] || READ_TOOLS),
      addendum: `You are answering as the "${d.name}" department of NEXORA (agents: ${d.roles.join(", ")}). ${d.mission} Use the tools for live data. You can search and add to the structured memory (brain_search / brain_remember; rules only via memory_propose_rule) and create tasks (tasks_add). Keep answers short.`,
      emit: (ev) => {
        if (ev.type === "ai.tool") pushFeed({ dept: deptId, from: d.roles[0], to: ev.name, text: "използва инструмент" });
      },
    }));
    pushFeed({ dept: deptId, from: d.name, to: "Ти", text: answer.slice(0, 300) });
    return answer;
  } finally {
    running.delete(deptId);
    bus.emit("agents.state");
  }
}
export const resetDepartmentChat = (deptId) => chats.delete(deptId);

// Scheduling lives in the persistent job queue (core/queue.js, autopilot.js).

export const agentContext = () => ({ activity: recentActivity(20) });
