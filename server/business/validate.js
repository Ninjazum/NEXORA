// Business Launch Engine — from an idea to "scale, improve or stop", one stage at a time, with evidence:
//   research stages run Deep Research (citations) · demand needs REAL evidence from you (interviews, sign-ups,
//   pre-orders, payments — market statistics are not willingness to pay) · model / pricing / MVP are AI PROPOSALS
//   grounded in the research · feasibility is deterministic arithmetic on inputs you confirm · every important step
//   waits for YOUR decision in the Decision Center. Nothing is bought, built or sent by this engine.
import { z } from "zod";
import { bus, log } from "../bus.js";
import { getBusiness, saveBusiness, businessEvent, businessFinance } from "./hub.js";
import { startResearch, getResearch } from "../research/deep.js";
import { aiStructured } from "../ai.js";
import { aiAvailable } from "../ai-gateway.js";
import { createDecision } from "../core/decisions.js";
import { addTask } from "../tasks.js";
import { prospectStats } from "../leads/intel.js";

export const STAGES = [
  { key: "opportunity", label: "Възможност", kind: "research", q: (v) => `Каква е бизнес възможността „${v.idea}“ за пазар ${v.market}: кой има този проблем, колко често, как го решава сега, кои тенденции го правят актуален?` },
  { key: "market", label: "Пазар", kind: "research", q: (v) => `Пазар за „${v.idea}“ в ${v.market}: брой потенциални клиенти (фирми/хора), размер, растеж, сезонност. Само данни с източник и година.` },
  { key: "problems", label: "Проблеми на клиентите", kind: "research", q: (v) => `Какви конкретни проблеми и оплаквания имат клиентите, свързани с „${v.idea}“ в ${v.market}? Форуми, ревюта, групи, статии.` },
  { key: "competitors", label: "Конкуренти", kind: "research", q: (v) => `Конкуренти и съществуващи решения за „${v.idea}“ в ${v.market}: имена, какво предлагат, цени (с източник), слабости по ревюта.` },
  { key: "demand", label: "Доказан интерес", kind: "evidence" },
  { key: "model", label: "Бизнес модел", kind: "ai" },
  { key: "pricing", label: "Цени", kind: "ai" },
  { key: "feasibility", label: "Финансова проверка", kind: "calc" },
  { key: "decision", label: "Твоето решение", kind: "decision", options: [{ id: "go", label: "Продължи към MVP" }, { id: "pivot", label: "Промени идеята" }, { id: "stop", label: "Спри" }] },
  { key: "mvp", label: "MVP план", kind: "ai" },
  { key: "development", label: "Разработка", kind: "owner", doc: "Задачите от MVP плана са в Задачи. Отбележи етапа, когато MVP е готов." },
  { key: "acquisition", label: "Първи клиенти", kind: "owner", doc: "Lead Intelligence намира фирми за този бизнес; добави ги в CRM и се свържи. Отбележи, когато имаш първи клиенти." },
  { key: "launch", label: "Пускане", kind: "owner", doc: "Бизнесът става „Активен“." },
  { key: "evaluation", label: "Оценка", kind: "review" },
  { key: "scale", label: "Разшири, подобри или спри", kind: "decision", options: [{ id: "scale", label: "Разшири" }, { id: "improve", label: "Подобри" }, { id: "stop", label: "Спри" }] },
];
// genuine interest: what counts and the minimum before a "go" can be recommended
export const EVIDENCE = { interview: "Разговор/интервю", signup: "Записване в списък", reply: "Положителен отговор на оферта", preorder: "Предварителна поръчка", payment: "Плащане", loi: "Писмо за намерение" };
const strongEnough = (ev) => {
  const n = (t) => ev.filter((e) => e.type === t).reduce((a, e) => a + e.count, 0);
  const paid = n("payment") + n("preorder") + n("loi");
  const soft = n("interview") + n("signup") + n("reply");
  return { paid, soft, ok: paid >= 1 || soft >= 5, rule: "поне 1 плащане/предварителна поръчка/писмо за намерение или поне 5 разговора, записвания или положителни отговора" };
};

export function startValidation(businessId, { idea, market }, by = "ти") {
  const b = getBusiness(businessId);
  if (!b) throw new Error("Няма такъв бизнес.");
  if (b.validation && !["stopped", "done"].includes(b.validation.status)) throw new Error("Валидирането вече тече.");
  const i = String(idea || b.objective || "").trim();
  if (i.length < 10) throw new Error("Опиши идеята с едно-две изречения.");
  b.validation = { status: "running", idea: i.slice(0, 600), market: String(market || b.market || "България").slice(0, 200), startedAt: Date.now(), by, stage: 0, stages: STAGES.map((s) => ({ key: s.key, label: s.label, kind: s.kind, status: "pending" })), evidence: [], feasibility: null, notes: [] };
  if (["idea", "paused"].includes(b.status)) b.status = "validating";
  saveBusiness(b);
  businessEvent(b.id, `стартирано валидиране на „${i.slice(0, 80)}“ (${by})`);
  return advanceValidation(b.id);
}

const stageOf = (v, key) => v.stages.find((s) => s.key === key);
const researchText = (v) => ["opportunity", "market", "problems", "competitors"].map((k) => stageOf(v, k)).filter((s) => s?.output).map((s) => `## ${s.label}\n${s.output.summary}\n${(s.output.claims || []).slice(0, 12).map((c) => `- (${c.status}, ${c.domain || "?"}${c.asOf ? `, ${c.asOf}` : ""}) ${c.claim}`).join("\n")}\nUnknown: ${(s.output.unknowns || []).join("; ")}`).join("\n\n");

const Model = z.object({ customer: z.string(), problem: z.string(), valueProposition: z.string(), revenueModel: z.string(), channels: z.array(z.string()), keyCosts: z.array(z.string()), assumptions: z.array(z.string()), risks: z.array(z.string()) });
const Pricing = z.object({ tiers: z.array(z.object({ name: z.string(), priceEur: z.number(), period: z.string(), includes: z.string() })), competitorPrices: z.array(z.object({ competitor: z.string(), price: z.string(), source: z.string() })), rationale: z.string(), assumptions: z.array(z.string()) });
const Mvp = z.object({ scope: z.array(z.string()), outOfScope: z.array(z.string()), milestones: z.array(z.object({ title: z.string(), weeks: z.number() })), firstCustomers: z.string() });

async function runAiStage(b, s) {
  const v = b.validation;
  const base = `Business idea: "${v.idea}" · market: ${v.market}\nResearch (each claim was verified against a source page; use only this, say "unknown" otherwise):\n${researchText(v) || "(no research)"}\nEvidence of demand from the founder: ${JSON.stringify(v.evidence.map((e) => ({ type: e.type, count: e.count, note: e.note })))}\n`;
  if (s.key === "model") return aiStructured(`${base}Propose a business model in Bulgarian. List every assumption explicitly (assumptions) — anything not supported by the research or evidence is an assumption.`, Model, { noCache: true, maxTokens: 2500 });
  if (s.key === "pricing") return aiStructured(`${base}Business model: ${JSON.stringify(stageOf(v, "model").output)}\nPropose 1-3 price tiers in EUR (Bulgarian text). competitorPrices: ONLY prices that appear in the research claims, with the source domain; leave the list empty if none. Mark anything else as an assumption.`, Pricing, { noCache: true, maxTokens: 2000 });
  if (s.key === "mvp") return aiStructured(`${base}Model: ${JSON.stringify(stageOf(v, "model").output)}\nPricing: ${JSON.stringify(stageOf(v, "pricing").output?.tiers || [])}\nPlan the smallest MVP that lets the first paying customers use it (Bulgarian): scope, outOfScope, 3-6 milestones with weeks, how to get the first 3-5 customers.`, Mvp, { noCache: true, maxTokens: 2000 });
  throw new Error("непознат AI етап");
}

/** Deterministic feasibility: monthly profit and break-even from inputs you confirm. Inputs are labelled assumptions. */
export function setFeasibility(businessId, inputs, by = "ти") {
  const b = getBusiness(businessId);
  if (!b?.validation) throw new Error("Няма валидиране.");
  const I = z.object({ priceEur: z.number().min(0).max(1e6), customersPerMonth: z.number().min(0).max(1e6), variableCostPerCustomerEur: z.number().min(0).max(1e6), fixedCostsPerMonthEur: z.number().min(0).max(1e7), setupCostEur: z.number().min(0).max(1e7).default(0) }).parse(inputs);
  const c = (x) => Math.round(x * 100);
  const revenue = c(I.priceEur) * I.customersPerMonth;
  const variable = c(I.variableCostPerCustomerEur) * I.customersPerMonth;
  const profit = revenue - variable - c(I.fixedCostsPerMonthEur);
  const margin = c(I.priceEur) - c(I.variableCostPerCustomerEur);
  const breakEvenCustomers = margin > 0 ? Math.ceil(c(I.fixedCostsPerMonthEur) / margin) : null;
  const paybackMonths = profit > 0 && I.setupCostEur > 0 ? +((c(I.setupCostEur) / profit)).toFixed(1) : null;
  b.validation.feasibility = { inputs: I, by, at: Date.now(), result: { revenueEur: revenue / 100, variableCostsEur: variable / 100, profitPerMonthEur: profit / 100, contributionPerCustomerEur: margin / 100, breakEvenCustomers, paybackMonths }, label: "изчислено от въведените допускания (не прогноза)" };
  saveBusiness(b);
  return advanceValidation(b.id);
}

export function addEvidence(businessId, { type, count = 1, note = "", source = "" }, by = "ти") {
  const b = getBusiness(businessId);
  if (!b?.validation) throw new Error("Няма валидиране.");
  if (!EVIDENCE[type]) throw new Error("Непознат вид доказателство.");
  const n = Math.max(1, Math.min(10000, Math.round(Number(count) || 1)));
  b.validation.evidence.push({ type, count: n, note: String(note).slice(0, 300), source: String(source).slice(0, 300), by, at: Date.now() });
  saveBusiness(b);
  businessEvent(b.id, `доказателство за интерес: ${EVIDENCE[type]} ×${n} (${by})`);
  return advanceValidation(b.id);
}

/** You mark an owner stage done (or skip a stage, with a note — skipped evidence stays visible). */
export function completeStage(businessId, key, { skip = false, note = "" } = {}, by = "ти") {
  const b = getBusiness(businessId);
  const s = b?.validation && stageOf(b.validation, key);
  if (!s) throw new Error("Няма такъв етап.");
  if (["done", "skipped"].includes(s.status)) return b;
  if (!skip && !["owner", "evidence", "review", "calc"].includes(s.kind)) throw new Error("Този етап се изпълнява от NEXORA или с решение.");
  if (!skip && s.kind === "evidence" && !strongEnough(b.validation.evidence).ok) throw new Error(`Още няма достатъчно доказан интерес: ${strongEnough(b.validation.evidence).rule}. Може да го пропуснеш изрично.`);
  s.status = skip ? "skipped" : "done";
  s.note = String(note).slice(0, 300);
  s.at = Date.now();
  if (key === "launch" && !skip) b.status = "active";
  saveBusiness(b);
  businessEvent(b.id, `етап „${s.label}“ ${skip ? "пропуснат" : "завършен"} (${by})${note ? `: ${note}` : ""}`, skip ? "warn" : "ok");
  return advanceValidation(b.id);
}

/** Run every stage that can run now; stop at the first one that waits (research running, your input, a decision). */
export async function advanceValidation(businessId) {
  let b = getBusiness(businessId);
  const v = b?.validation;
  if (!v || v.status !== "running") return b;
  for (const s of v.stages) {
    if (["done", "skipped"].includes(s.status)) continue;
    const def = STAGES.find((x) => x.key === s.key);
    if (s.kind === "research") {
      if (!s.researchId) {
        try {
          const r = startResearch({ objective: def.q(v), depth: "standard", by: `Business Launch · ${b.name}`, businessId: b.id });
          Object.assign(s, { researchId: r.id, status: "running", startedAt: Date.now() });
        } catch (err) {
          Object.assign(s, { status: "blocked", note: err.message });
        }
        saveBusiness(b);
        return getBusiness(b.id);
      }
      const r = getResearch(s.researchId);
      if (r?.status === "done") {
        s.output = { researchId: r.id, title: r.report.title, summary: r.report.summary, unknowns: r.report.unknowns, confidence: r.report.confidence, claims: r.report.claims.slice(0, 20).map((c) => ({ claim: c.claim, status: c.status, asOf: c.asOf, domain: c.source?.domain })), sources: r.report.sources.length };
        Object.assign(s, { status: "done", at: Date.now() });
        continue;
      }
      if (["failed", "cancelled"].includes(r?.status)) {
        Object.assign(s, { status: "blocked", note: `проучването е ${r.status === "failed" ? "неуспешно" : "спряно"} — пусни го отново` });
        s.researchId = null;
      } else s.status = "running";
      saveBusiness(b);
      return getBusiness(b.id);
    }
    if (s.kind === "evidence") {
      const e = strongEnough(v.evidence);
      s.progress = e;
      if (e.ok) {
        Object.assign(s, { status: "done", at: Date.now() });
        continue;
      }
      s.status = "waiting_owner";
      s.doc = `Добави реални доказателства (Business Hub › Валидиране). Нужно: ${e.rule}. Статистика за пазара не е доказателство, че някой ще плати.`;
      saveBusiness(b);
      return getBusiness(b.id);
    }
    if (s.kind === "ai") {
      if (!aiAvailable()) {
        s.status = "blocked";
        s.note = "няма AI в момента — ще продължи по-късно";
        saveBusiness(b);
        return getBusiness(b.id);
      }
      try {
        s.output = await runAiStage(b, s);
        s.label_note = "AI предложение — провери го";
        Object.assign(s, { status: "done", at: Date.now() });
        if (s.key === "mvp") for (const m of s.output.milestones.slice(0, 6)) addTask({ title: `[${b.name}] MVP: ${m.title} (~${m.weeks} седм.)`.slice(0, 200), dept: "assistant", priority: "normal", createdBy: "Business Launch Engine" });
        b = { ...b, validation: v };
        saveBusiness(b);
        continue;
      } catch (err) {
        Object.assign(s, { status: "blocked", note: err.message.slice(0, 200) });
        saveBusiness(b);
        return getBusiness(b.id);
      }
    }
    if (s.kind === "calc") {
      if (v.feasibility) {
        s.output = v.feasibility;
        Object.assign(s, { status: "done", at: Date.now() });
        continue;
      }
      const tier = stageOf(v, "pricing")?.output?.tiers?.[0];
      s.status = "waiting_owner";
      s.doc = `Въведи допусканията (цена, клиенти на месец, разходи) — NEXORA смята печалбата и точката на рентабилност.${tier ? ` Предложена цена: ${tier.priceEur} € ${tier.period}.` : ""}`;
      saveBusiness(b);
      return getBusiness(b.id);
    }
    if (s.kind === "decision") {
      if (s.answer) {
        Object.assign(s, { status: "done", at: Date.now() });
        if (["stop"].includes(s.answer.option)) {
          v.status = "stopped";
          b.status = "paused";
          saveBusiness(b);
          businessEvent(b.id, "валидирането е спряно по твое решение", "warn");
          return getBusiness(b.id);
        }
        if (s.answer.option === "pivot") {
          v.status = "stopped";
          b.status = "idea";
          saveBusiness(b);
          businessEvent(b.id, "решение: промени идеята — започни ново валидиране с новата идея", "warn");
          return getBusiness(b.id);
        }
        continue;
      }
      if (!s.decisionId) {
        const ev = strongEnough(v.evidence);
        const f = v.feasibility?.result;
        const body = s.key === "decision"
          ? `Идея: ${v.idea}\nПазар: ${v.market}\n\nДоказан интерес: ${ev.paid} платили/поръчали, ${ev.soft} разговора/записвания/отговора — ${ev.ok ? "достатъчно" : "НЕДОСТАТЪЧНО"} (${ev.rule}).\n${f ? `Финансова проверка (по твоите допускания): печалба ${f.profitPerMonthEur} €/мес., рентабилност при ${f.breakEvenCustomers ?? "—"} клиента.` : "Финансова проверка: няма."}\n\n${ev.ok ? "Препоръка: доказателствата позволяват малък MVP." : "Препоръка: без доказан интерес не инвестирай сериозно — събери още доказателства или промени идеята."}`
          : `Оценка: ${JSON.stringify(stageOf(v, "evaluation")?.output || {})}`;
        const d = createDecision({ kind: "choice", title: `${b.name}: ${def.label}`, body, options: def.options, allowText: false, agent: "Business Launch Engine", stepId: `biz:${b.id}:${s.key}`, priority: "high" });
        s.decisionId = d.id;
      }
      s.status = "waiting_owner";
      saveBusiness(b);
      return getBusiness(b.id);
    }
    if (s.kind === "review") {
      const fin = businessFinance(b.id);
      s.output = { month: fin.month, actual: fin.actual, prospects: prospectStats(b.id), note: "реални суми от Business Hub; прогнозите и симулациите не са включени" };
      s.status = "waiting_owner";
      s.doc = "Прегледай реалните числа и отбележи оценката като завършена — тогава идва решението „разшири, подобри или спри“.";
      saveBusiness(b);
      return getBusiness(b.id);
    }
    if (s.kind === "owner") {
      s.status = "waiting_owner";
      s.doc = def.doc;
      saveBusiness(b);
      return getBusiness(b.id);
    }
  }
  v.status = "done";
  saveBusiness(b);
  businessEvent(b.id, "всички етапи на валидирането са завършени", "ok");
  return getBusiness(b.id);
}

// research finished → the business waiting for it continues; your decision → the stage records it
bus.on("research.done", async ({ id }) => {
  const r = getResearch(id);
  if (!r?.business_id) return;
  try {
    await advanceValidation(r.business_id);
  } catch (err) {
    log("warn", "business", `Валидиране: ${err.message}`);
  }
});
bus.on("decision.answered", async ({ stepId, answer }) => {
  const m = String(stepId || "").match(/^biz:([\w-]+):(\w+)$/);
  if (!m) return;
  const b = getBusiness(m[1]);
  const s = b?.validation && stageOf(b.validation, m[2]);
  if (!s || s.answer) return;
  s.answer = answer?.dismissed ? { option: "stop", by: answer.by, note: "затворено без отговор" } : { option: answer?.option || null, text: answer?.text || "", by: answer?.by || "ти", at: Date.now() };
  if (!s.answer.option) return; // an answer without a choice decides nothing
  saveBusiness(b);
  businessEvent(b.id, `решение „${s.label}“: ${STAGES.find((x) => x.key === s.key).options.find((o) => o.id === s.answer.option)?.label || s.answer.option}${s.answer.text ? ` — ${s.answer.text}` : ""}`, "ok");
  try {
    await advanceValidation(b.id);
  } catch (err) {
    log("warn", "business", `Валидиране: ${err.message}`);
  }
});
