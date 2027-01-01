// NEXORA Business Commander / Mission Engine.
//   goal → plan (AI over the Capability Registry, or a template) → YOU approve plan + budget → steps run as a dependency
//   graph (independent steps in parallel), each through its module and the Autopilot (approvals, limits, emergency stop)
//   → questions to you through the Decision Center → replanning (always approved by you) → KPIs, success criteria, report.
// Hard rules, enforced here: a mission can only use the capabilities you approved for it; replanning never adds a
// capability or money without your approval; the mission ad budget must fit the free part of the monthly "Реклама"
// budget; product tests started by a mission are only ever SMALLER than your Launch Engine settings.
import { z } from "zod";
import { db, uid, execLog } from "./core/db.js";
import { bus, log } from "./bus.js";
import { requestAction, getApproval, getPolicy, budgetUsage } from "./core/policy.js";
import { CATEGORIES, getBusiness, spentThisMonth, businessEvent } from "./business/hub.js";
const budgetSummary = (b) => Object.entries(CATEGORIES).filter(([c, d]) => c !== "ads" && b[d.field] > 0).map(([, d]) => ` · ${d.label} ${b[d.field]} €`).join("");
import { registerModule, registerCapability, getCapability, capabilityCatalog, listCapabilities } from "./core/capabilities.js";
import { createDecision, getDecision, listDecisions, answerDecision } from "./core/decisions.js";
import { addTask, listTasks } from "./tasks.js";
import { listProducts } from "./commerce/products.js";
import { createLaunch, getLaunch, cancelLaunch } from "./commerce/launch.js";
import { leaderboard, discoverySettings } from "./trading/discovery.js";
import { PLAYBOOKS } from "./agents.js";

// A mission reserves money per category from ITS business (and the global Autopilot caps where they exist).
// Simultaneous missions can never hold more than the business's monthly budget per category; only you change budgets.
const eurField = z.number().min(0).max(100000).default(0);
const Budget = z.object({ adsEur: z.number().min(0).max(100000), days: z.number().int().min(1).max(180), aiEur: eurField, researchEur: eurField, suppliersEur: eurField, infrastructureEur: eurField, softwareEur: eurField, developmentEur: eurField, otherEur: eurField });

/**
 * Can this mission's budget be reserved? Per category: requested, free room and why not. Checks the business's monthly
 * budget minus its actual spend this month and what its OTHER active missions hold; ads also the Autopilot "Реклама"
 * cap, suppliers the Autopilot "Поръчки към доставчици" cap. Categories other than ads need a business with a budget.
 */
export function budgetCheck(budget, businessId = null, exceptId = null) {
  const out = [];
  const b = businessId ? getBusiness(businessId) : null;
  if (businessId && !b) return [{ category: "business", ok: false, why: "бизнесът не съществува" }];
  const others = db.prepare("SELECT id, data FROM missions WHERE status IN ('running','waiting','paused')").all().filter((r) => r.id !== exceptId).map((r) => JSON.parse(r.data)).filter((d) => businessId && d.businessId === businessId);
  for (const [cat, def] of Object.entries(CATEGORIES)) {
    const want = Number(budget[def.field] || 0);
    if (!(want > 0)) continue;
    const row = { category: cat, label: def.label, requested: want, ok: true, why: null, room: null };
    if (cat === "ads") {
      row.room = adRoom(exceptId);
      if (want > row.room) Object.assign(row, { ok: false, why: `над свободното от месечния лимит „Реклама“ в Autopilot (${row.room} €)` });
    }
    if (cat === "suppliers") {
      const lim = getPolicy().budgets.supplier_orders;
      const free = +(lim.monthly - budgetUsage("supplier_orders").month).toFixed(2);
      if (want > free) Object.assign(row, { ok: false, why: `над свободното от лимита „Поръчки към доставчици“ (${free})` });
    }
    if (b) {
      const cap = b.budgets?.[cat]?.monthly;
      if (cap == null) {
        if (cat !== "ads") Object.assign(row, { ok: false, why: `бизнесът „${b.name}“ няма бюджет за „${def.label}“ — задай го в Business Hub` });
      } else {
        const held = others.reduce((a, d) => a + Number(d.budget?.[def.field] || 0), 0);
        const room = +(cap - spentThisMonth(b.id, cat) - held).toFixed(2);
        row.room = row.room == null ? room : Math.min(row.room, room);
        if (want > room && row.ok) Object.assign(row, { ok: false, why: `над свободното в бюджета на „${b.name}“ (${room} € от ${cap} €/мес.; други мисии държат ${held} €)` });
      }
    } else if (cat !== "ads") Object.assign(row, { ok: false, why: `разход за „${def.label}“ изисква мисията да е към бизнес с такъв бюджет` });
    out.push(row);
  }
  return out;
}
const assertBudget = (budget, businessId, exceptId) => {
  const bad = budgetCheck(budget, businessId, exceptId).filter((r) => !r.ok);
  if (bad.length) throw new Error(`Бюджетът не може да се резервира: ${bad.map((r) => `${r.label || r.category} ${r.requested ?? ""} € — ${r.why}`).join("; ")}`);
};
const ACTIVE = ["running", "waiting"];
const parse = (r) => r && { ...r, plan: JSON.parse(r.plan), data: JSON.parse(r.data), events: JSON.parse(r.events) };
export const getMission = (id) => parse(db.prepare("SELECT * FROM missions WHERE id = ?").get(id));
export const listMissions = (limit = 30) => db.prepare("SELECT * FROM missions ORDER BY created_at DESC LIMIT ?").all(limit).map(parse);
function save(m) {
  m.updated_at = Date.now();
  db.prepare("UPDATE missions SET title = ?, status = ?, plan = ?, data = ?, events = ?, updated_at = ?, next_at = ? WHERE id = ?").run(m.title, m.status, JSON.stringify(m.plan), JSON.stringify(m.data), JSON.stringify(m.events.slice(-150)), m.updated_at, m.next_at || 0, m.id);
  bus.emit("mission.changed", { id: m.id });
}
function event(m, text, level = "info", step = null) {
  const last = m.events.at(-1);
  if (last && last.text === text && last.step === step) return;
  m.events.push({ at: Date.now(), step, level, text: String(text).slice(0, 300) });
  execLog("core", "mission", level === "error" ? "failed" : "done", `Мисия „${m.title}“: ${text}`, m.id);
}

/** Ad money still free this month under the Autopilot "Реклама" budget, minus what other active missions hold. */
export function adRoom(exceptId = null) {
  const cap = getPolicy().budgets.ad_spend;
  const used = budgetUsage("ad_spend").month;
  const held = db.prepare(`SELECT id, data FROM missions WHERE status IN ('running','waiting','paused')`).all().filter((r) => r.id !== exceptId).reduce((a, r) => a + (JSON.parse(r.data).budget?.adsEur || 0), 0);
  return Math.max(0, +(cap.monthly - used - held).toFixed(2));
}

// ── step helpers ─────────────────────────────────────────────
const wait = (text, min = 30) => ({ wait: text, retryMin: min });
const done = (text, result = null) => ({ done: text, result });

async function viaAutopilot(m, step, actionId, payload) {
  const a = m.data.approvals[step.id];
  if (a) {
    const ap = getApproval(a);
    if (ap?.status === "executed") return done("изпълнено след одобрение", ap.result);
    if (["pending", "approved"].includes(ap?.status)) return wait("чака одобрение в Autopilot › Одобрения", 5);
    return { fail: `${ap?.status === "rejected" ? "отказано" : ap?.status || "неуспешно"}: ${ap?.title}` };
  }
  const r = await requestAction(actionId, payload, { trigger: "auto", requestedBy: `Мисия „${m.title}“`, idemKey: `mission:${m.id}:${step.id}` });
  if (r.status === "executed" || r.status === "duplicate") return done("изпълнено", r.result);
  if (r.status === "awaiting_approval") {
    m.data.approvals[step.id] = r.approvalId;
    return wait("чака одобрение в Autopilot › Одобрения", 5);
  }
  if (r.status === "skipped") return wait(`${r.reason} — превключи режима на двигателя в Autopilot`, 60);
  return wait(`блокирано: ${r.reason}`, 60);
}

// ── built-in modules and their capabilities (the Registry is open: plugins add more) ──
registerModule({ id: "core", name: "Ядро", description: "Задачи за теб, въпроси, изчакване, отчети, playbooks" });
registerModule({ id: "commerce", name: "Магазин", description: "Product Hunter и Launch Engine" });
registerModule({ id: "marketing", name: "Маркетинг", description: "Creative Studio" });
registerModule({ id: "trading", name: "Трейдинг", description: "Strategy Discovery, демо стратегии, Market Watch" });

const sym = z.string().regex(/^[A-Z0-9]{3,12}$/);
const tf = z.enum(["15m", "30m", "1h", "4h", "1d"]);
registerCapability({
  id: "hunt_products", module: "commerce", label: "Търси продукти (Product Hunter)", doc: "keywords: 1-5 search terms (English works best with CJ)",
  params: z.object({ keywords: z.array(z.string().min(2).max(40)).min(1).max(5) }), output: "нови продукти в Pipeline", permissions: ["cj.read"], risk: "low", timeoutMs: 300_000, retry: { max: 3, backoffMin: 60 },
  async run(m, st, deps) {
    const before = new Set(listProducts().map((p) => p.id));
    const r = await deps.hunt({ keywords: st.params.keywords, by: `Мисия „${m.title}“` });
    if (r?.skipped) return wait(r.skipped, 60);
    const fresh = listProducts().filter((p) => !before.has(p.id)).map((p) => p.id);
    m.data.hunted.push(...fresh);
    return done(`${fresh.length} нови продукта (${(r?.rejected || []).length} отхвърлени)`, { created: fresh.length });
  },
});
registerCapability({
  id: "launch_products", module: "commerce", label: "Пусни продукти (Launch Engine)", doc: "count: 1-5 products; the best candidates are taken unless productIds are given; the mission ad budget is split between them",
  params: z.object({ count: z.number().int().min(1).max(5), productIds: z.array(z.string()).max(5).optional() }), output: "пускания с рекламен тест", permissions: ["shopify.draft", "ads.spend"], risk: "high",
  cost: (p, m) => ({ adsEur: m?.data?.budget?.adsEur ?? null, note: "рекламата на продукт е бюджетът на мисията ÷ брой продукти (и не повече от Launch Engine)" }), timeoutMs: 120_000,
  async run(m, st) {
    if (!st.result) {
      const per = +(m.data.budget.adsEur / st.params.count).toFixed(2);
      const ids = st.params.productIds?.length ? st.params.productIds : null;
      const made = [], errors = [];
      for (let i = 0; i < st.params.count; i++) {
        try {
          const preferred = ids?.[i] ?? m.data.hunted.find((pid) => !made.some((l) => l.product_id === pid) && listProducts().find((p) => p.id === pid)?.supplier?.vid) ?? null;
          made.push(createLaunch({ productId: preferred, by: `Мисия „${m.title}“`, limits: { maxTestSpend: per, missionId: m.id } }));
        } catch (err) {
          errors.push(err.message);
          if (/Няма подходящ кандидат/.test(err.message)) break;
        }
      }
      if (!made.length) return wait(`няма какво да се пусне: ${errors[0] || "няма кандидати"}`, 120);
      m.data.launches.push(...made.map((l) => l.id));
      st.result = { started: made.length, perProductEur: per, errors };
      return wait(`стартирани ${made.length} пускания · до ${per} € реклама на продукт`, 1);
    }
    const ls = m.data.launches.map(getLaunch).filter(Boolean);
    const open = ls.filter((l) => ["running", "waiting_user", "waiting_approval", "blocked"].includes(l.status));
    if (open.length) {
      const w = open.find((l) => l.status !== "running");
      return wait(`${ls.length - open.length}/${ls.length} готови${w ? ` · „${w.name}“: ${w.data.waiting || w.status}` : ""}`, 30);
    }
    const winners = ls.filter((l) => ["winner", "promising"].includes(l.data.outcome)).length;
    return done(`${ls.length} теста приключиха · ${winners} обещаващи`, { ...st.result, finished: ls.length, winners });
  },
});
registerCapability({
  id: "creative_pack", module: "marketing", label: "Рекламни материали (Creative Studio)", doc: "a video script and a landing page for every product this mission launched",
  params: z.object({}), output: "сценарии и страници", permissions: ["ai"], risk: "low", cost: () => ({ aiCalls: "2 на продукт" }), timeoutMs: 600_000,
  async run(m, st, deps) {
    const pids = [...new Set(m.data.launches.map(getLaunch).filter(Boolean).map((l) => l.product_id))];
    if (!pids.length) return done("няма пуснати продукти — пропускам");
    if (!deps.aiAvailable()) return done("няма AI — материалите се правят ръчно в Creative Studio");
    const made = [...(st.result?.done || [])];
    for (const pid of pids.filter((x) => !made.includes(x))) {
      try {
        await deps.script(pid);
        await deps.landing(pid);
        made.push(pid);
      } catch (err) {
        if (err.quota) return wait(err.message, Math.max(5, ((err.retryAt || Date.now() + 30 * 60e3) - Date.now()) / 60e3));
        log("warn", "core", `Мисия: материали за ${pid}: ${err.message}`);
      }
    }
    return done(`сценарий и страница за ${made.length} продукта (Creative Studio)`, { done: made });
  },
});
registerCapability({
  id: "discover_strategies", module: "trading", label: "Изследвай стратегии (Discovery)", doc: "markets: [{symbol, tf}], experiments per run 1-10 (daily/monthly caps still apply)",
  params: z.object({ markets: z.array(z.object({ symbol: sym, tf })).min(1).max(4), experiments: z.number().int().min(1).max(10) }), output: "експерименти и класация", permissions: ["market.read", "ai"], risk: "low", cost: (p) => ({ aiCalls: `до ${p.experiments}` }), timeoutMs: 1_800_000,
  async run(m, st, deps) {
    const r = await deps.discover({ markets: st.params.markets, perRun: st.params.experiments });
    if (r?.skipped) return wait(r.skipped, 240);
    return done(`${r.experiments} експеримента · ${r.passed} минаха holdout`, { experiments: r.experiments, passed: r.passed });
  },
});
registerCapability({
  id: "deploy_best_strategy", module: "trading", label: "Пусни най-добрата стратегия в демо", doc: "the best strategy that passed the holdout on that market goes to the demo forward test (approval by the trading mode)",
  params: z.object({ symbol: sym, tf }), output: "стратегия във forward тест", permissions: ["trading.demo"], risk: "medium",
  async run(m, st) {
    const best = leaderboard().find((x) => x.symbol === st.params.symbol && x.tf === st.params.tf && x.status === "validated");
    if (!best && !m.data.approvals[st.id]) return done(`няма минала стратегия за ${st.params.symbol} ${st.params.tf} — нищо не се пуска`, { deployed: false });
    const r = await viaAutopilot(m, st, "trading.deploy_discovery", { strategyId: best?.id ?? st.result?.strategyId, name: best?.name ?? "", symbol: st.params.symbol, tf: st.params.tf });
    if (r.done) return done(`„${best?.name ?? "стратегията"}“ търгува в демо (forward тест)`, { deployed: true, strategyId: best?.id });
    return r;
  },
});
registerCapability({
  id: "market_brief", module: "trading", label: "Пазарен брифинг (Market Watch)", doc: "news, volatility and limits right now", params: z.object({}), output: "брифинг", permissions: ["market.read"], risk: "low",
  async run(m, st, deps) {
    const r = await deps.brief();
    return done(`брифинг: ${r.brief === "ai" ? "AI" : "по правилата"} · ${r.alerts} нови сигнала`, r);
  },
});
registerCapability({
  id: "playbook", module: "core", label: "Playbook на отдел", doc: `id: one of ${PLAYBOOKS.map((p) => `${p.id} (${p.name})`).join(", ")}`, params: z.object({ id: z.enum(PLAYBOOKS.map((p) => p.id)) }), output: "отчет на отдела", permissions: ["ai"], risk: "low",
  async run(m, st) {
    const r = await viaAutopilot(m, st, "playbook.run", { id: st.params.id });
    return r.done ? done(`${PLAYBOOKS.find((p) => p.id === st.params.id)?.name} — готово`) : r;
  },
});
registerCapability({
  id: "human_task", module: "core", label: "Задача за теб", doc: "something only the founder can do (connect an account, pay, sign); blocking waits until the task is done",
  params: z.object({ title: z.string().min(3).max(160), dept: z.enum(["assistant", "trading", "commerce", "intel", "marketing", "support", "finance", "security"]).default("assistant"), blocking: z.boolean().default(true) }), output: "изпълнена задача", risk: "low",
  async run(m, st) {
    if (!st.result?.taskId) {
      const t = addTask({ title: `[${m.title}] ${st.params.title}`.slice(0, 200), dept: st.params.dept, priority: "high", createdBy: "Business Commander" });
      st.result = { taskId: t.id };
      if (!st.params.blocking) return done("задачата е създадена", st.result);
    }
    const t = listTasks().find((x) => x.id === st.result.taskId);
    if (!t || t.status === "done") return done("задачата е изпълнена", st.result);
    return wait(`чака задачата „${st.params.title}“ (Задачи)`, 30);
  },
});
registerCapability({
  id: "ask_owner", module: "core", label: "Попитай теб", doc: "a question to the founder through the Decision Center: question, 0-6 options, allowText; kind: choice|clarification|consultation|info_request|proposal; replan: true = the rest of the plan is reworked from the answer (and you approve the new plan)",
  params: z.object({ question: z.string().min(5).max(300), options: z.array(z.string().min(1).max(120)).max(6).default([]), allowText: z.boolean().default(true), kind: z.enum(["choice", "clarification", "consultation", "info_request", "proposal"]).default("choice"), context: z.string().max(1500).default(""), replan: z.boolean().default(false) }),
  output: "твоят отговор", risk: "low",
  async run(m, st, deps) {
    if (!st.result?.decisionId) {
      const d = createDecision({ kind: st.params.kind, title: st.params.question, body: `Мисия „${m.title}“${st.params.context ? `\n\n${st.params.context}` : ""}`, options: st.params.options.map((label, i) => ({ id: `o${i + 1}`, label })), allowText: st.params.allowText || !st.params.options.length, missionId: m.id, stepId: st.id, agent: "Business Commander", priority: "normal" });
      st.result = { decisionId: d.id };
      return wait(`чака твоя отговор (Решения, код ${d.code})`, 60);
    }
    const d = getDecision(st.result.decisionId);
    if (!d || d.status === "dismissed") return { fail: "въпросът е затворен без отговор" };
    if (d.status !== "answered") return wait(`чака твоя отговор (Решения, код ${d.code})`, 60);
    m.data.answers = { ...(m.data.answers || {}), [st.id]: { question: st.params.question, ...d.answer } };
    if (st.params.replan && deps.replan) {
      try {
        await deps.replan(m, `Собственикът отговори на „${st.params.question}“: ${d.answer.label || ""} ${d.answer.text || ""}`.trim(), { blocking: true, fromStep: st.id });
      } catch (err) {
        event(m, `преработката на плана не мина: ${err.message}`, "warn", st.id);
      }
    }
    return done(`отговор: ${d.answer.label || d.answer.text}`, { answer: d.answer });
  },
});
registerCapability({
  id: "wait", module: "core", label: "Изчакай", doc: "days to wait (e.g. to collect test results)", params: z.object({ days: z.number().min(0.1).max(30) }), risk: "low",
  async run(m, st) {
    st.result ||= { until: Date.now() + st.params.days * 86400e3 };
    if (Date.now() >= st.result.until) return done("изчакано");
    return wait(`до ${new Date(st.result.until).toLocaleString("bg-BG")}`, Math.min(240, Math.max(5, (st.result.until - Date.now()) / 60e3)));
  },
});
registerCapability({
  id: "report", module: "core", label: "Отчет", doc: "final KPIs and summary — always the last step", params: z.object({}), risk: "low",
  async run(m, st, deps) {
    const k = missionKpis(m);
    const criteria = evaluateCriteria(m, k);
    let summary = null;
    if (deps.aiAvailable()) {
      try {
        summary = await deps.summarize(`Business mission report in Bulgarian, 4-6 short sentences, honest: say plainly what did not work. Goal: ${m.goal}\nPlanned KPIs: ${JSON.stringify(m.plan.kpis)}\nSuccess criteria: ${JSON.stringify(criteria)}\nMeasured: ${JSON.stringify(k)}\nOwner's answers: ${JSON.stringify(m.data.answers || {})}\nSteps: ${JSON.stringify(m.plan.steps.map((s) => ({ step: s.title, state: s.state, note: s.note })))}`);
      } catch (err) {
        log("warn", "core", `Мисия: AI отчетът не мина (${err.message})`);
      }
    }
    m.data.report = { at: Date.now(), kpis: k, criteria, success: criteria.length ? criteria.every((c) => c.met) : null, summary: summary || ruleReport(k) };
    return done("отчетът е готов", { success: m.data.report.success });
  },
});

/** Back-compat for the API and the planner: the enabled capabilities as { id: { label, doc, params } }. */
export const CAPS = new Proxy({}, { get: (_t, id) => getCapability(String(id)) ?? undefined, ownKeys: () => listCapabilities().map((c) => c.id), getOwnPropertyDescriptor: (_t, id) => (getCapability(String(id)) ? { enumerable: true, configurable: true, value: getCapability(String(id)) } : undefined) });
export const METRICS = ["productsFound", "launches", "launchesDone", "winners", "promising", "orders", "revenueEur", "adSpendEur", "profitEur", "experiments", "strategiesPassed", "strategiesDeployed"];

/**
 * Check and normalise a plan: unknown / disabled capabilities and bad params are dropped (and listed), dependencies are
 * resolved ("after": 1-based indexes or step ids; default = the previous step), "report" is always last and waits for all.
 */
export function normalizePlan(raw, { startIndex = 1, prevIds = [] } = {}) {
  const steps = [], dropped = [];
  const idOf = new Map(); // raw index (1-based) → step id
  (raw.steps || []).forEach((s, i) => {
    const cap = getCapability(s.type);
    let params = s.params ?? s.paramsJson;
    if (typeof params === "string") {
      try {
        params = JSON.parse(params || "{}");
      } catch {
        params = null;
      }
    }
    if (s.type === "human_task" && params && typeof params === "object" && !params.title && s.title) params = { ...params, title: String(s.title).slice(0, 160) };
    if (s.type === "ask_owner" && params && typeof params === "object" && !params.question && s.title) params = { ...params, question: String(s.title).slice(0, 300) };
    const p = cap?.params.safeParse(params ?? {});
    if (!cap || !p.success) {
      dropped.push(`${s.type || "?"}: ${cap ? p.error.issues.map((x) => `${x.path.join(".")} ${x.message}`).join("; ") : "непозната или изключена способност"}`);
      return;
    }
    if (s.type === "report") return;
    const id = `s${startIndex + steps.length}`;
    idOf.set(i + 1, id);
    let after;
    if (Array.isArray(s.after)) after = s.after.map((x) => (typeof x === "number" ? idOf.get(x) : String(x))).filter((x) => x && (steps.some((y) => y.id === x) || prevIds.includes(x)));
    else after = steps.length ? [steps.at(-1).id] : prevIds.slice(-1);
    steps.push({ id, type: s.type, title: String(s.title || cap.label).slice(0, 120), why: String(s.why || "").slice(0, 300), params: p.data, after, state: "pending", risk: cap.risk });
  });
  steps.push({ id: `s${startIndex + steps.length}`, type: "report", title: "Отчет", why: "резултатите спрямо целите", params: {}, after: [...prevIds, ...steps.map((x) => x.id)], state: "pending", risk: "low" });
  return {
    summary: String(raw.summary || "").slice(0, 600),
    kpis: (raw.kpis || []).slice(0, 6).map((k) => ({ name: String(k.name).slice(0, 80), target: String(k.target).slice(0, 80), ...(METRICS.includes(k.metric) && [">=", "<=", ">", "<", "="].includes(k.op) && Number.isFinite(Number(k.value)) ? { metric: k.metric, op: k.op, value: Number(k.value) } : {}) })),
    risks: (raw.risks || []).slice(0, 6).map((x) => String(x).slice(0, 200)),
    needsFromUser: (raw.needsFromUser || []).slice(0, 6).map((x) => String(x).slice(0, 200)),
    steps,
    dropped,
  };
}

// ── templates (work without AI) ──────────────────────────────
export const TEMPLATES = {
  launch: { label: "Пусни продукти", fields: ["keywords", "count"], build: ({ keywords = [], count = 2 }) => ({ summary: `Намира продукти${keywords.length ? ` за „${keywords.join(", ")}“` : ""}, пуска до ${count} в рекламен тест и прави рекламни материали.`, kpis: [{ name: "Пуснати продукти", target: String(count), metric: "launches", op: ">=", value: count }, { name: "Winner", target: "≥ 1", metric: "winners", op: ">=", value: 1 }, { name: "Реална печалба", target: "> 0 €", metric: "profitEur", op: ">", value: 0 }], steps: [...(keywords.length ? [{ type: "hunt_products", params: { keywords } }] : []), { type: "launch_products", params: { count } }, { type: "creative_pack", params: {} }] }) },
  trading: { label: "Намери стратегия", fields: ["symbol", "tf", "experiments"], build: ({ symbol = "BTCUSD", tf: t = "1h", experiments = 4 }) => ({ summary: `Изследва стратегии за ${symbol} ${t} и пуска най-добрата в демо.`, kpis: [{ name: "Експерименти", target: String(experiments), metric: "experiments", op: ">=", value: experiments }, { name: "Минали holdout", target: "≥ 1", metric: "strategiesPassed", op: ">=", value: 1 }], steps: [{ type: "discover_strategies", params: { markets: [{ symbol, tf: t }], experiments } }, { type: "deploy_best_strategy", params: { symbol, tf: t } }] }) },
  weekly: { label: "Седмичен преглед", fields: [], build: () => ({ summary: "Пазарен брифинг, финансов отчет и контент план за седмицата (независимите стъпки вървят паралелно).", kpis: [], steps: [{ type: "market_brief", params: {}, after: [] }, { type: "playbook", params: { id: "finance.report" }, after: [] }, { type: "playbook", params: { id: "marketing.plan" }, after: [] }] }) },
};

/** What NEXORA has right now — given to the planner so it plans with what exists. */
export function contextSnapshot(deps = {}) {
  const products = listProducts();
  const stage = (s) => products.filter((p) => (p.status || "research") === s).length;
  return {
    commerce: { cj: deps.cjConnected?.() ?? null, stores: deps.stores?.() ?? null, products: { research: stage("research"), candidate: stage("candidate"), testing: stage("testing"), winner: stage("winner") } },
    ads: { meta: deps.metaConnected?.() ?? null, adRoomEur: adRoom(), dailyCapEur: getPolicy().budgets.ad_spend.daily },
    trading: { discoveryMarkets: discoverySettings().markets, sources: deps.sources?.() ?? null },
    ai: deps.aiAvailable?.() ?? false,
    metrics: METRICS,
  };
}

/** Create a mission in "draft": the plan waits for your approval. */
export function createMission({ goal, title = null, plan, budget, source = "AI", recurrenceDays = null, businessId = null }) {
  const b = Budget.parse(budget);
  if (businessId && !getBusiness(businessId)) throw new Error("Няма такъв бизнес.");
  const p = normalizePlan(plan);
  const id = uid(10);
  const m = { id, title: String(title || goal).slice(0, 80), goal: String(goal).slice(0, 1000), status: "draft", plan: p, data: { budget: b, source, launches: [], hunted: [], approvals: {}, answers: {}, recurrenceDays: recurrenceDays > 0 ? Math.min(90, recurrenceDays) : null, businessId: businessId || null }, events: [], created_at: Date.now(), next_at: 0 };
  db.prepare("INSERT INTO missions (id, title, goal, status, plan, data, events, created_at, updated_at, next_at) VALUES (?,?,?,?,?,?,?,?,?,0)").run(id, m.title, m.goal, m.status, "{}", "{}", "[]", m.created_at, m.created_at);
  event(m, `планът е готов (${source}): ${p.steps.length} стъпки${p.dropped.length ? ` · отхвърлени ${p.dropped.length}` : ""}`);
  save(m);
  return getMission(id);
}

/** Your approval starts the mission. It fixes WHICH capabilities this mission may use and its money. */
export function approveMission(id, { removeSteps = [], recurrenceDays = undefined, by = "ти" } = {}) {
  const m = getMission(id);
  if (!m) throw new Error("Няма такава мисия.");
  if (m.status !== "draft") throw new Error("Мисията вече е одобрена или приключила.");
  m.plan.steps = m.plan.steps.filter((s) => !removeSteps.includes(s.id) || s.type === "report");
  for (const s of m.plan.steps) s.after = (s.after || []).filter((x) => m.plan.steps.some((y) => y.id === x));
  const needsAds = m.plan.steps.some((s) => s.type === "launch_products");
  if (needsAds && !(m.data.budget.adsEur > 0)) throw new Error("Мисията пуска продукти — задай рекламен бюджет.");
  const room = adRoom(id);
  if (m.data.budget.adsEur > room) throw new Error(`Рекламният бюджет на мисията (${m.data.budget.adsEur} €) е над свободното от месечния лимит „Реклама“ (${room} €). Намали го или увеличи лимита в Autopilot › Бюджети.`);
  assertBudget(m.data.budget, m.data.businessId, id);
  // a business may limit which capabilities its missions use
  const allowedByBiz = m.data.businessId ? getBusiness(m.data.businessId)?.permissions || [] : [];
  const blocked = allowedByBiz.length ? m.plan.steps.filter((s) => s.type !== "report" && !allowedByBiz.includes(s.type)).map((s) => s.type) : [];
  if (blocked.length) throw new Error(`Бизнесът не разрешава: ${[...new Set(blocked)].join(", ")} (Business Hub › Разрешения).`);
  if (recurrenceDays !== undefined) m.data.recurrenceDays = recurrenceDays > 0 ? Math.min(90, recurrenceDays) : null;
  m.status = "running";
  m.data.allowedCaps = [...new Set(m.plan.steps.map((s) => s.type))];
  m.data.approvedAt = Date.now();
  m.data.approvedBy = by;
  m.data.deadline = Date.now() + m.data.budget.days * 86400e3;
  if (m.data.businessId) businessEvent(m.data.businessId, `мисия „${m.title}“ е одобрена (${by})`, "ok");
  event(m, `одобрена от ${by} · бюджет за реклама ${m.data.budget.adsEur} €${budgetSummary(m.data.budget)} · срок ${m.data.budget.days} дни · способности: ${m.data.allowedCaps.join(", ")}${m.data.recurrenceDays ? ` · повтаря се на ${m.data.recurrenceDays} дни` : ""}`, "ok");
  save(m);
  return getMission(id);
}

export async function cancelMission(id, { by = "ти", cascade = false } = {}) {
  const m = getMission(id);
  if (!m) throw new Error("Няма такава мисия.");
  if (!["draft", "paused", ...ACTIVE].includes(m.status)) throw new Error("Мисията вече е приключила.");
  m.status = "cancelled";
  let stopped = 0;
  if (cascade) {
    for (const lid of m.data.launches) {
      try {
        await cancelLaunch(lid, `мисия „${m.title}“ (${by})`);
        stopped++;
      } catch {}
    }
  }
  event(m, `спряна от ${by}${cascade ? ` · спрени пускания: ${stopped} (кампаниите са на пауза)` : " (започнатите пускания продължават по своите правила)"}`, "warn");
  save(m);
  return getMission(id);
}

export function pauseMission(id, by = "ти") {
  const m = getMission(id);
  if (!m || !ACTIVE.includes(m.status)) throw new Error("Само работеща мисия може да се паузира.");
  m.status = "paused";
  event(m, `на пауза (${by}) — нищо ново не се стартира; вече пуснатите тестове продължават по своите правила`, "warn");
  save(m);
  return getMission(id);
}
export function resumeMission(id, by = "ти") {
  const m = getMission(id);
  if (!m || m.status !== "paused") throw new Error("Мисията не е на пауза.");
  m.status = "running";
  m.next_at = 0;
  event(m, `продължава (${by})`, "ok");
  save(m);
  return getMission(id);
}

/** Change the money of a running mission — an explicit decision of yours, checked against the free room. */
export function setMissionBudget(id, patch, by = "ти") {
  const m = getMission(id);
  if (!m || ["done", "cancelled", "failed"].includes(m.status)) throw new Error("Няма такава активна мисия.");
  const clean = Object.fromEntries(Object.entries(patch || {}).filter(([, v]) => v !== undefined && v !== null));
  const b = Budget.parse({ ...m.data.budget, ...clean });
  if (b.adsEur > adRoom(id)) throw new Error(`Над свободното от месечния лимит „Реклама“ (${adRoom(id)} €).`);
  if (m.status !== "draft") assertBudget(b, m.data.businessId, id);
  m.data.budget = b;
  if (m.data.approvedAt) m.data.deadline = m.data.approvedAt + b.days * 86400e3;
  event(m, `бюджетът е сменен от ${by}: реклама ${b.adsEur} €${budgetSummary(b)} · ${b.days} дни`, "ok");
  save(m);
  return getMission(id);
}

/** Assign a DRAFT mission to a business (its budgets and permissions apply from the approval on). */
export function setMissionBusiness(id, businessId, by = "ти") {
  const m = getMission(id);
  if (!m || m.status !== "draft") throw new Error("Бизнесът се избира преди одобрението.");
  if (businessId && !getBusiness(businessId)) throw new Error("Няма такъв бизнес.");
  m.data.businessId = businessId || null;
  event(m, businessId ? `към бизнес „${getBusiness(businessId).name}“ (${by})` : `без бизнес (${by})`);
  save(m);
  return getMission(id);
}

// ── replanning: always a proposal you approve ────────────────
/** Store a revised plan for the unfinished part. New capabilities are listed — approval adds them, never silently. */
export function storeRevision(m, plan, { reason = "", blocking = false } = {}) {
  const doneIds = m.plan.steps.filter((s) => ["done", "failed", "skipped"].includes(s.state)).map((s) => s.id);
  const n = Math.max(...m.plan.steps.map((s) => Number(s.id.slice(1)) || 0)) + 1;
  const p = normalizePlan(plan, { startIndex: n, prevIds: doneIds });
  const newCaps = [...new Set(p.steps.map((s) => s.type))].filter((t) => !(m.data.allowedCaps || []).includes(t));
  m.data.revision = { at: Date.now(), reason: String(reason).slice(0, 400), blocking, steps: p.steps, summary: p.summary, kpis: p.kpis, dropped: p.dropped, newCaps };
  event(m, `предложен е нов план за оставащото (${p.steps.length} стъпки${newCaps.length ? ` · НОВИ способности: ${newCaps.join(", ")}` : ""}) — чака одобрение`, "warn");
  save(m);
  // the proposal also lands in the Decision Center (and Telegram), so you can approve it from anywhere
  createDecision({
    kind: "proposal",
    title: `Нов план за мисия „${m.title}“`,
    body: `${reason ? `Защо: ${reason}\n\n` : ""}${p.steps.map((s, i) => `${i + 1}. ${s.title}`).join("\n")}${newCaps.length ? `\n\n⚠ Нови способности, които одобряваш с плана: ${newCaps.join(", ")}` : ""}\nРекламният бюджет не се променя (${m.data.budget.adsEur} €).`,
    options: [{ id: "yes", label: "Одобри новия план" }, { id: "no", label: "Остави стария" }],
    missionId: m.id,
    stepId: `revision:${m.data.revision.at}`,
    agent: "Business Commander",
    priority: blocking ? "high" : "normal",
  });
  return m;
}
export function decideRevision(id, approve, by = "ти") {
  const m = getMission(id);
  if (!m?.data.revision) throw new Error("Няма предложен нов план.");
  const r = m.data.revision;
  m.data.revision = null;
  // close the matching question in the Decision Center when you decided on the mission screen
  for (const d of listDecisions({ status: "open,postponed", missionId: m.id }).filter((x) => x.step_id === `revision:${r.at}`)) {
    try {
      answerDecision(d.id, { option: approve ? "yes" : "no", by });
    } catch {}
  }
  if (approve) {
    const keep = m.plan.steps.filter((s) => ["done", "failed", "skipped"].includes(s.state));
    m.plan.steps = [...keep, ...r.steps];
    if (r.summary) m.plan.summary = r.summary;
    if (r.kpis?.length) m.plan.kpis = r.kpis;
    m.data.allowedCaps = [...new Set([...(m.data.allowedCaps || []), ...r.newCaps])];
    if (["done"].includes(m.status)) m.status = "running";
    m.next_at = 0;
    event(m, `новият план е одобрен от ${by}${r.newCaps.length ? ` · разрешени нови способности: ${r.newCaps.join(", ")}` : ""}`, "ok");
  } else event(m, `новият план е отхвърлен от ${by} — продължава старият`, "info");
  save(m);
  return getMission(id);
}

// ── KPIs and success criteria ────────────────────────────────
export function missionKpis(m) {
  const ls = m.data.launches.map(getLaunch).filter(Boolean);
  const sum = (f) => +ls.reduce((a, l) => a + (l.data.result?.[f] || 0), 0).toFixed(2);
  const disc = m.plan.steps.filter((s) => s.type === "discover_strategies" && s.result);
  return {
    productsFound: m.data.hunted.length,
    launches: ls.length,
    launchesDone: ls.filter((l) => ["done", "failed", "cancelled"].includes(l.status)).length,
    winners: ls.filter((l) => l.data.outcome === "winner").length,
    promising: ls.filter((l) => l.data.outcome === "promising").length,
    orders: sum("orders"),
    revenueEur: sum("revenue"),
    adSpendEur: sum("adSpend"),
    profitEur: sum("profit"),
    adBudgetEur: m.data.budget.adsEur,
    experiments: disc.reduce((a, s) => a + (s.result.experiments || 0), 0),
    strategiesPassed: disc.reduce((a, s) => a + (s.result.passed || 0), 0),
    strategiesDeployed: m.plan.steps.filter((s) => s.type === "deploy_best_strategy" && s.result?.deployed).length,
  };
}
export function evaluateCriteria(m, k = missionKpis(m)) {
  const cmp = { ">=": (a, b) => a >= b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, "<": (a, b) => a < b, "=": (a, b) => a === b };
  return m.plan.kpis.filter((x) => x.metric).map((x) => ({ name: x.name, metric: x.metric, op: x.op, value: x.value, actual: k[x.metric], met: cmp[x.op](Number(k[x.metric]) || 0, x.value) }));
}
function ruleReport(k) {
  const parts = [];
  if (k.launches) parts.push(`${k.launches} пускания (${k.launchesDone} приключени), ${k.winners} winner, ${k.promising} обещаващи; ${k.orders} поръчки, реклама ${k.adSpendEur} € от ${k.adBudgetEur} €, реална печалба ${k.profitEur} €.`);
  if (k.experiments) parts.push(`${k.experiments} експеримента със стратегии, ${k.strategiesPassed} минаха holdout, ${k.strategiesDeployed} пуснати в демо.`);
  return parts.join(" ") || "Мисията приключи — виж стъпките за подробности.";
}

// ── the engine: a dependency graph, independent steps in parallel ──
const FINISHED = ["done", "failed", "skipped"];
let running = false;
/** Advance every active mission. deps are injected by the Autopilot (modules, AI). */
export async function advanceMissions({ deps, only = null, force = false } = {}) {
  if (running) return { skipped: "вече тече" };
  running = true;
  const out = [];
  try {
    const rows = db.prepare(`SELECT id FROM missions WHERE status IN ('running','waiting') ${force ? "" : "AND next_at <= ?"} ORDER BY created_at`).all(...(force ? [] : [Date.now()]));
    for (const { id } of rows) if (!only || only === id) out.push(await advanceOne(id, deps));
  } finally {
    running = false;
  }
  return { missions: out.length, out };
}

const withTimeout = (p, ms, label) => Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${label}: няма резултат за ${Math.round(ms / 1000)} сек.`)), ms))]);

async function runStep(m, st, deps) {
  const cap = getCapability(st.type);
  if (!cap) return { fail: "модулът на тази способност е изключен" };
  if (!(m.data.allowedCaps || []).includes(st.type)) return { fail: "способността не е одобрена за тази мисия" };
  // capabilities marked "always" ask before EVERY run, on top of the plan approval
  if (cap.approval === "always" && !st.permit) {
    if (!st.permitDecision) {
      const d = createDecision({ kind: "approval", title: `Да изпълня ли „${st.title}“?`, body: `Мисия „${m.title}“ · риск: ${cap.risk}${cap.cost ? ` · ${JSON.stringify(cap.cost(st.params, m))}` : ""}`, options: [{ id: "yes", label: "Да, изпълни" }, { id: "no", label: "Не, пропусни" }], missionId: m.id, stepId: `${st.id}:permit`, agent: "Business Commander", priority: "high" });
      st.permitDecision = d.id;
    }
    const d = getDecision(st.permitDecision);
    if (d?.status !== "answered") return d?.status === "dismissed" ? { skip: "отказано" } : wait(`чака разрешение (Решения, код ${d?.code})`, 30);
    if (d.answer.option !== "yes") return { skip: "ти каза „не“" };
    st.permit = true;
  }
  try {
    const r = await withTimeout(Promise.resolve(cap.run(m, st, deps)), cap.timeoutMs, st.title);
    st.errors = 0;
    return r;
  } catch (err) {
    if (err.quota) return wait(err.message, Math.max(5, Math.round(((err.retryAt || Date.now() + 30 * 60e3) - Date.now()) / 60e3)));
    st.errors = (st.errors || 0) + 1;
    return st.errors >= cap.retry.max ? { fail: err.message } : wait(`грешка: ${err.message} — нов опит (${st.errors}/${cap.retry.max})`, cap.retry.backoffMin);
  }
}

async function advanceOne(id, deps) {
  const m = getMission(id);
  if (getPolicy().emergency.active) {
    m.status = "waiting";
    m.next_at = Date.now() + 30 * 60e3;
    event(m, "Emergency Stop е активен", "warn");
    save(m);
    return { id, status: m.status };
  }
  if (m.data.revision?.blocking) {
    m.status = "waiting";
    m.next_at = Date.now() + 60 * 60e3;
    event(m, "чака одобрение на новия план", "info");
    save(m);
    return { id, status: m.status };
  }
  for (let pass = 0; pass < 20; pass++) {
    const byId = new Map(m.plan.steps.map((s) => [s.id, s]));
    const ready = m.plan.steps.filter((s) => !FINISHED.includes(s.state) && (s.after || []).every((d) => FINISHED.includes(byId.get(d)?.state ?? "done")) && !(s.nextAt > Date.now()));
    if (!m.plan.steps.some((s) => !FINISHED.includes(s.state))) {
      m.status = "done";
      event(m, `мисията приключи${m.data.report?.success === true ? " · критериите за успех са изпълнени" : m.data.report?.success === false ? " · не всички критерии са изпълнени" : ""}`, "ok");
      bus.emit("commerce.event", { kind: "product", title: `🏁 Мисия: ${m.title}`, text: m.data.report?.summary?.slice(0, 300) || "приключи" });
      if (m.data.recurrenceDays) bus.emit("mission.recur", { id: m.id });
      break;
    }
    if (!ready.length) break;
    const results = await Promise.all(
      ready.map(async (st) => {
        if (st.type !== "report" && m.data.deadline && Date.now() > m.data.deadline) return [st, { skip: "срокът на мисията изтече" }];
        st.state = "running";
        st.startedAt ||= Date.now();
        return [st, await runStep(m, st, deps)];
      }),
    );
    let progressed = false;
    for (const [st, r] of results) {
      if (r.done) {
        Object.assign(st, { state: "done", note: r.done, doneAt: Date.now(), nextAt: null });
        if (r.result) st.result = { ...(st.result || {}), ...r.result };
        event(m, `${st.title}: ${r.done}`, "ok", st.id);
        progressed = true;
      } else if (r.fail) {
        Object.assign(st, { state: "failed", note: r.fail, nextAt: null });
        event(m, `${st.title}: ${r.fail}`, "error", st.id);
        progressed = true;
      } else if (r.skip) {
        Object.assign(st, { state: "skipped", note: r.skip, nextAt: null });
        event(m, `${st.title}: пропусната — ${r.skip}`, "warn", st.id);
        progressed = true;
      } else {
        Object.assign(st, { state: "waiting", note: r.wait, nextAt: Date.now() + (r.retryMin || 30) * 60e3 });
        event(m, `${st.title}: ${r.wait}`, "info", st.id);
      }
    }
    if (m.data.revision?.blocking) break;
    if (!progressed) break;
  }
  if (m.status !== "done") {
    const waiting = m.plan.steps.filter((s) => s.state === "waiting");
    m.status = waiting.length || m.data.revision?.blocking ? "waiting" : "running";
    m.next_at = waiting.length ? Math.min(...waiting.map((s) => s.nextAt || Date.now() + 30 * 60e3)) : Date.now() + 60e3;
  }
  save(m);
  return { id, status: m.status };
}

/**
 * Why a recurring copy may NOT start by itself (empty = it may). The repeat re-checks everything the original
 * approval checked, against TODAY's state: the business still exists and is not paused/archived, every budget
 * category still fits (business budgets, other missions, Autopilot caps), every capability is still enabled, and
 * the business still permits each step type. Anything failing → the copy stays a draft for your approval.
 */
export function recurBlockers(m, exceptId = null) {
  const why = [];
  const bizId = m.data.businessId || null;
  const biz = bizId ? getBusiness(bizId) : null;
  if (bizId && !biz) why.push("бизнесът вече не съществува");
  if (biz && ["paused", "archived"].includes(biz.status)) why.push(`бизнесът „${biz.name}“ е ${biz.status === "paused" ? "на пауза" : "архивиран"}`);
  if (m.plan.steps.some((s) => s.type === "launch_products") && !(m.data.budget.adsEur > 0)) why.push("няма рекламен бюджет за пускане на продукти");
  if (!bizId || biz) for (const r of budgetCheck(m.data.budget, bizId, exceptId).filter((x) => !x.ok)) why.push(`${r.label || r.category}: ${r.why}`);
  const caps = [...new Set(m.plan.steps.map((s) => s.type))];
  const off = caps.filter((t) => t !== "report" && !getCapability(t));
  if (off.length) why.push(`изключени способности: ${off.join(", ")}`);
  const allowedByBiz = biz?.permissions || [];
  const blocked = allowedByBiz.length ? caps.filter((t) => t !== "report" && !allowedByBiz.includes(t)) : [];
  if (blocked.length) why.push(`бизнесът вече не разрешава: ${blocked.join(", ")}`);
  const notApproved = caps.filter((t) => !(m.data.allowedCaps || []).includes(t));
  if (notApproved.length) why.push(`неодобрени способности: ${notApproved.join(", ")}`);
  return why;
}

/** A recurring mission: the same approved plan, budget and business start again — only if everything still fits. */
export function recurMission(id) {
  const m = getMission(id);
  if (!m?.data.recurrenceDays || m.data.recurredAs) return null;
  const plan = { summary: m.plan.summary, kpis: m.plan.kpis, steps: m.plan.steps.filter((s) => s.type !== "report").map((s) => ({ type: s.type, title: s.title, why: s.why, params: s.params, after: (s.after || []).map((a) => Number(a.slice(1))).filter((n) => n < Number(s.id.slice(1))) })) };
  const bizId = m.data.businessId && getBusiness(m.data.businessId) ? m.data.businessId : null;
  const n = createMission({ goal: m.goal, title: m.title, plan, budget: m.data.budget, source: `повторение на ${m.id}`, recurrenceDays: m.data.recurrenceDays, businessId: bizId });
  m.data.recurredAs = n.id;
  save(m);
  const fresh = getMission(n.id);
  // the copy inherits the approval only for what the original approval covered
  fresh.data.allowedCaps = (m.data.allowedCaps || []).filter((t) => fresh.plan.steps.some((s) => s.type === t));
  const blockers = recurBlockers({ ...fresh, data: { ...fresh.data, businessId: m.data.businessId || null } }, n.id);
  if (!blockers.length) {
    fresh.status = "running";
    fresh.data.approvedAt = Date.now();
    fresh.data.approvedBy = `повторение (одобрено с ${m.id})`;
    fresh.data.deadline = Date.now() + fresh.data.budget.days * 86400e3;
    fresh.next_at = Date.now() + m.data.recurrenceDays * 86400e3;
    event(fresh, `повторение: старт след ${m.data.recurrenceDays} дни (бюджет, бизнес и способности са проверени отново)`, "ok");
  } else {
    fresh.data.allowedCaps = [];
    fresh.data.recurBlockers = blockers;
    event(fresh, `повторение: НЕ стартира само — ${blockers.join("; ")}. Чака твое одобрение.`, "warn");
  }
  save(fresh);
  return getMission(n.id);
}

export const nudgeMission = (id) => db.prepare("UPDATE missions SET next_at = 0 WHERE id = ?").run(id);
export const nudgeWaiting = () => {
  db.prepare("UPDATE missions SET next_at = 0 WHERE status = 'waiting'").run();
  // step-level wait times stay: a step only re-runs when its own time is up or something it waits for changed
};
/** Something a step waits for changed (answer, approval): let it run now. */
export function wakeStep(missionId, stepId = null) {
  const m = getMission(missionId);
  if (!m) return;
  for (const s of m.plan.steps) if (s.state === "waiting" && (!stepId || s.id === stepId || stepId.startsWith(`${s.id}:`))) s.nextAt = 0;
  m.next_at = 0;
  save(m);
}
export { capabilityCatalog };
