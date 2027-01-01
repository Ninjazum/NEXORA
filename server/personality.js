// Personality Engine — HOW Jarvis talks (style, length, humour, address), never WHAT it may do. The style text is
// appended after the fixed system prompt and says explicitly that it cannot change any rule above it (truthfulness,
// sources, safety, trading and money limits). Settings: Jarvis › AI Gateway › Личност, or by command ("стил кратко").
import { z } from "zod";
import { kvGet, kvSet } from "./core/db.js";
import { bus } from "./bus.js";

export const STYLES = {
  balanced: { label: "Балансиран", text: "" },
  concise: { label: "Кратък", text: "Style: very short. One or two sentences unless the founder asks for detail; no preamble, no recap." },
  detailed: { label: "Подробен", text: "Style: thorough. Explain the reasoning, give steps and the key numbers with their sources; use short headings or bullet lists when that helps." },
  formal: { label: "Официален", text: "Style: formal and neutral — no jokes, no nicknames, polite plural forms in Bulgarian (Вие)." },
  friendly: { label: "Приятелски", text: "Style: warm and encouraging, plain words, light humour where it fits." },
  technical: { label: "Технически", text: "Style: technical and exact — precise terms, numbers with units, explicit assumptions, code or commands ready to paste when relevant." },
};
const Settings = z.object({
  style: z.enum(Object.keys(STYLES)),
  humor: z.number().int().min(0).max(2), // 0 none · 1 dry, rare (default) · 2 more playful
  address: z.boolean(), // may it call the founder "шефе"
  voiceFriendly: z.boolean(), // replies are read aloud: short sentences, no tables
});
const DEFAULTS = { style: "balanced", humor: 1, address: true, voiceFriendly: true };
export const personality = () => ({ ...DEFAULTS, ...kvGet("ai.personality", {}) });
export function setPersonality(patch) {
  const next = Settings.parse({ ...personality(), ...patch });
  kvSet("ai.personality", next);
  bus.emit("ai.personality", next);
  return next;
}
/** The style addendum for the system prompt ("" for the default, so the cached prompt stays identical). */
export function personalityAddendum() {
  const p = personality();
  const parts = [];
  if (STYLES[p.style].text) parts.push(STYLES[p.style].text);
  if (p.humor === 0) parts.push("No humour or wit at all.");
  if (p.humor === 2) parts.push("A bit more playful wit is welcome, never at the expense of accuracy.");
  if (!p.address || p.style === "formal") parts.push('Do not address the founder as "шефе".');
  if (!p.voiceFriendly) parts.push("Replies are read on screen, not aloud: longer structured answers and tables are fine when useful.");
  if (!parts.length) return "";
  return `Personality settings (style only — they never change any rule above: truthfulness, sources, safety, approvals, trading and money limits always win):\n- ${parts.join("\n- ")}`;
}
