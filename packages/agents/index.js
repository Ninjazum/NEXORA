import { z } from "zod";
export const AUTONOMY = {
  observe: { label: "Наблюдава", doc: "само чете данни и отговаря — нищо не променя" },
  suggest: { label: "Предлага", doc: "чете, създава задачи, записва в паметта, предлага правила и мисии — ти решаваш" },
  act: { label: "Действа", doc: "може да ползва и избраните инструменти за действие; всяко действие минава през Autopilot и неговите одобрения и лимити" },
};
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const AgentConfig = z.object({
  name: z.string().min(2).max(60),
  dept: z.enum(["assistant", "trading", "commerce", "intel", "marketing", "support", "finance", "security", "custom"]).default("custom"),
  businessId: z.string().max(20).nullable().default(null), // the business this agent works for (its memory scope too)
  objective: z.string().min(5).max(600),
  instructions: z.string().max(3000).default(""),
  tools: z.array(z.string().max(60)).max(40).default([]),
  autonomy: z.enum(Object.keys(AUTONOMY)).default("observe"),
  model: z.object({ prefer: z.enum(["auto", "gemini", "anthropic", "ollama"]).default("auto"), strict: z.boolean().default(false), allowPaid: z.boolean().default(false) }).default({ prefer: "auto", strict: false, allowPaid: false }),
  memoryScope: z.enum(["own", "dept", "global"]).default("dept"),
  limits: z.object({ maxRunsPerDay: z.number().int().min(1).max(100).default(12), maxToolCalls: z.number().int().min(1).max(30).default(8) }).default({ maxRunsPerDay: 12, maxToolCalls: 8 }),
  schedule: z
    .object({ kind: z.enum(["manual", "daily", "interval"]).default("manual"), time: hhmm.default("08:00"), days: z.array(z.number().int().min(0).max(6)).max(7).nullable().default(null), everyMin: z.number().int().min(30).max(10080).default(240), prompt: z.string().max(2000).default("") })
    .default({ kind: "manual", time: "08:00", days: null, everyMin: 240, prompt: "" }),
  communication: z
    .object({ channels: z.array(z.enum(["dashboard", "telegram", "discord"])).default(["dashboard"]), notifyOn: z.enum(["always", "findings", "never"]).default("findings"), quietFrom: hhmm.nullable().default(null), quietTo: hhmm.nullable().default(null) })
    .default({ channels: ["dashboard"], notifyOn: "findings", quietFrom: null, quietTo: null }),
});
