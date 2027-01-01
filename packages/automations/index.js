import { z } from "zod";
export const STEP_TYPES = {
  condition: "Условие", transform: "Данни", ai: "AI текст", agent: "Агент", research: "Проучване", task: "Задача", notify: "Известие до теб",
  memory: "Запис в паметта", http: "HTTP заявка", email: "Имейл", approval: "Одобрение", consult: "Въпрос към теб", delay: "Изчакване",
};
export const EVENTS = { "leadpilot.inquiry": "Ново запитване в LeadPilot", "research.done": "Готово проучване", "prospect.qualified": "Подходяща фирма (Lead Intelligence)", "saas.payment": "Плащане по абонамент", "saas.overdue": "Просрочен абонамент" };
const OUTGOING = (s) => s.type === "email" || (s.type === "http" && String(s.config?.method || "GET").toUpperCase() !== "GET");

const ref = z.string().regex(/^([a-z0-9_]{1,20}|end)$/).optional();
const CONFIG = {
  condition: z.object({ left: z.string().max(300), op: z.enum(["eq", "ne", "gt", "lt", "contains", "exists", "empty"]), right: z.string().max(300).default(""), then: ref, else: ref }),
  transform: z.object({ set: z.record(z.string().regex(/^[a-zA-Z_]\w{0,30}$/), z.string().max(2000)) }),
  ai: z.object({ prompt: z.string().min(5).max(4000) }),
  agent: z.object({ agentId: z.string().min(3).max(20), task: z.string().min(3).max(2000) }),
  research: z.object({ objective: z.string().min(8).max(1000), depth: z.enum(["quick", "standard", "deep"]).default("quick") }),
  task: z.object({ title: z.string().min(3).max(300), dept: z.enum(["assistant", "trading", "commerce", "intel", "marketing", "support", "finance", "security"]).default("assistant") }),
  notify: z.object({ title: z.string().min(2).max(200), text: z.string().max(2000).default("") }),
  memory: z.object({ title: z.string().min(2).max(160), text: z.string().min(2).max(4000) }),
  http: z.object({ method: z.enum(["GET", "POST"]).default("GET"), url: z.string().min(8).max(500), body: z.string().max(4000).default("") }),
  email: z.object({ to: z.string().min(3).max(300), subject: z.string().min(2).max(200), body: z.string().min(5).max(6000) }),
  approval: z.object({ title: z.string().min(3).max(200), body: z.string().max(2000).default(""), else: ref }),
  consult: z.object({ question: z.string().min(3).max(500), options: z.array(z.string().min(1).max(80)).max(6).default([]) }),
  delay: z.object({ minutes: z.number().int().min(1).max(43200) }),
};
const Step = z.object({ id: z.string().regex(/^[a-z0-9_]{1,20}$/), type: z.enum(Object.keys(STEP_TYPES)), name: z.string().max(80).default(""), config: z.record(z.string(), z.any()).default({}), next: ref, onError: z.string().regex(/^(stop|continue|[a-z0-9_]{1,20})$/).default("stop"), retry: z.object({ max: z.number().int().min(0).max(5).default(0), backoffSec: z.number().int().min(5).max(3600).default(60) }).default({ max: 0, backoffSec: 60 }) });
const Trigger = z.object({ type: z.enum(["manual", "schedule", "webhook", "event"]), event: z.enum(Object.keys(EVENTS)).optional(), schedule: z.object({ kind: z.enum(["daily", "interval"]), time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).default("08:00"), everyMin: z.number().int().min(15).max(10080).default(60), days: z.array(z.number().int().min(0).max(6)).max(7).nullable().default(null) }).optional() });
export const Definition = z.object({ trigger: Trigger, steps: z.array(Step).min(1).max(30) });

/** Full validation. Returns { ok, errors: [..], definition } — never throws for a bad workflow. */
export function validateDefinition(raw) {
  const errors = [];
  const p = Definition.safeParse(raw);
  if (!p.success) return { ok: false, errors: p.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) };
  const d = p.data;
  if (d.trigger.type === "event" && !d.trigger.event) errors.push("trigger: избери събитие");
  if (d.trigger.type === "schedule" && !d.trigger.schedule) errors.push("trigger: настрой графика");
  const ids = new Set();
  for (const s of d.steps) {
    if (ids.has(s.id)) errors.push(`${s.id}: повтарящ се идентификатор`);
    ids.add(s.id);
    const c = CONFIG[s.type].safeParse(s.config);
    if (!c.success) errors.push(...c.error.issues.map((i) => `${s.id} (${STEP_TYPES[s.type]}): ${i.path.join(".") || "настройки"} — ${i.message}`));
    else s.config = c.data;
  }
  const exists = (r) => !r || r === "end" || ids.has(r);
  for (const s of d.steps) {
    for (const r of [s.next, s.config?.then, s.config?.else, ["stop", "continue"].includes(s.onError) ? null : s.onError]) if (r && !exists(r)) errors.push(`${s.id}: сочи към несъществуваща стъпка „${r}“`);
  }
  if (errors.length) return { ok: false, errors };
  // edges: [to, approvedEdge] — an approval's "yes" path counts as approved, its "no" (else) path does not
  const idx = Object.fromEntries(d.steps.map((s, i) => [s.id, i]));
  const edges = (s) => {
    const nextDefault = s.next || d.steps[idx[s.id] + 1]?.id || "end";
    if (s.type === "condition") return [[s.config.then || nextDefault, false], [s.config.else || nextDefault, false]];
    if (s.type === "approval") return [[nextDefault, true], [s.config.else || "end", false]];
    const out = [[nextDefault, false]];
    if (!["stop", "continue"].includes(s.onError)) out.push([s.onError, false]);
    return out;
  };
  // cycles (DFS) — workflows are acyclic; repetition comes from the trigger
  const state = {};
  const visit = (id, path) => {
    if (id === "end") return;
    if (state[id] === 1) return errors.push(`цикъл: ${[...path, id].join(" → ")}`);
    if (state[id] === 2) return;
    state[id] = 1;
    for (const [to] of edges(d.steps[idx[id]])) visit(to, [...path, id]);
    state[id] = 2;
  };
  visit(d.steps[0].id, []);
  if (errors.length) return { ok: false, errors };
  // approval before every outgoing action, on EVERY path
  const approvedIn = {};
  const order = [];
  const seen = new Set();
  const topo = (id) => {
    if (id === "end" || seen.has(id)) return;
    seen.add(id);
    for (const [to] of edges(d.steps[idx[id]])) topo(to);
    order.unshift(id);
  };
  topo(d.steps[0].id);
  approvedIn[d.steps[0].id] = false;
  for (const id of order) {
    const s = d.steps[idx[id]];
    const inA = approvedIn[id] ?? true;
    if (OUTGOING(s) && !inA) errors.push(`${s.id} (${STEP_TYPES[s.type]}): нужна е стъпка „Одобрение“ преди нея по всеки път`);
    for (const [to, appr] of edges(s)) if (to !== "end") approvedIn[to] = (approvedIn[to] ?? true) && (inA || appr);
  }
  const unreachable = d.steps.filter((s) => !seen.has(s.id)).map((s) => s.id);
  if (unreachable.length) errors.push(`недостижими стъпки: ${unreachable.join(", ")}`);
  return { ok: !errors.length, errors, definition: d };
}
