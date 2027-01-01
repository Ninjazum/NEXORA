// Ollama — an optional LOCAL model (free, private: nothing leaves this computer). Set the model in Nexora › AI Gateway
// (e.g. "qwen3" or "llama3.1" after `ollama pull …`). Text, schema JSON and tool calling via /api/chat.
import { z } from "zod";
import { log } from "./bus.js";
import { gatewaySettings, withSlot, stats, ollamaModelName } from "./ai-gateway.js";
import { noteModelUse } from "./ai-receipts.js";
import { toGeminiContents } from "./ai-gemini.js";

const url = () => gatewaySettings().ollamaUrl.replace(/\/$/, "");
const model = () => ollamaModelName(); // the pinned local model, else the configured one
export class OllamaError extends Error {}

/**
 * Ollama silently cuts whatever does not fit its context window — by default only a few thousand tokens, less than NEXORA's
 * instructions and tool list. Ask for a window that fits this request, in a few fixed sizes (a new size reloads the model).
 */
export function contextFor(body) {
  const fixed = Number(process.env.NEXORA_OLLAMA_CTX);
  if (fixed >= 2048) return fixed;
  const text = JSON.stringify({ m: (body.messages || []).map(({ images, ...m }) => m), t: body.tools, f: body.format });
  const images = (body.messages || []).reduce((n, m) => n + (m.images?.length || 0), 0);
  const need = [...text].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 0.3 : 0.6), 0) + images * 2000 + 3000; // + room for the answer
  return [8192, 16384, 32768].find((n) => n >= need) || 65536;
}

async function chat(body, { signal = null } = {}) {
  return withSlot("ollama", async () => {
    const ctl = AbortSignal.timeout(180000);
    let res;
    try {
      res = await fetch(`${url()}/api/chat`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: model(), stream: false, options: { num_ctx: contextFor(body) }, ...body }), signal: signal ? AbortSignal.any([signal, ctl]) : ctl });
    } catch (err) {
      throw new OllamaError(`Ollama не отговаря на ${url()} (${err.message}) — пуснат ли е?`);
    }
    const j = await res.json().catch(() => ({}));
    if (!res.ok && body.tools?.length && /does not support tools/i.test(j.error || "")) throw new OllamaError(`Ollama: моделът ${model()} не може да ползва инструменти — избери друг (напр. qwen3 или llama3.1) в Nexora › AI Gateway.`);
    if (res.status === 404) throw new OllamaError(`Ollama: моделът ${body.model || model()} не е изтеглен — пусни „ollama pull ${body.model || model()}“.`);
    if (!res.ok) throw new OllamaError(`Ollama: ${j.error || res.status}`);
    stats.byProvider.ollama++;
    noteModelUse({ provider: "ollama", model: j.model || model(), tokensIn: j.prompt_eval_count || 0, tokensOut: j.eval_count || 0 });
    return j.message || {};
  });
}

/** A LOCAL vision model (e.g. qwen2.5vl, llava): image + question → schema JSON. Nothing leaves this computer. */
export async function ollamaVision(prompt, image, schema, { system = "", model: vm }) {
  const m = await chat({ model: vm, messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt, images: [image.data] }], format: z.toJSONSchema(schema) });
  let data;
  try {
    data = JSON.parse(String(m.content || "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new OllamaError("Локалният модел върна невалиден JSON.");
  }
  const p = schema.safeParse(data);
  if (!p.success) throw new OllamaError("Локалният модел върна отговор в неочакван формат.");
  return p.data;
}

/** Local models installed in Ollama (for the settings screen). */
export async function ollamaModels() {
  const res = await fetch(`${url()}/api/tags`, { signal: AbortSignal.timeout(5000) });
  const j = await res.json();
  return (j.models || []).map((m) => m.name);
}

export async function ollamaText(prompt, { system = "" } = {}) {
  const m = await chat({ messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }] });
  return String(m.content || "").trim();
}

export async function ollamaStructured(prompt, schema, { system = "" } = {}) {
  const m = await chat({ messages: [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: prompt }], format: z.toJSONSchema(schema) });
  let data;
  try {
    data = JSON.parse(String(m.content || "").replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new OllamaError("Ollama върна невалиден JSON.");
  }
  const p = schema.safeParse(data);
  if (!p.success) throw new OllamaError("Ollama върна отговор в неочакван формат.");
  return p.data;
}

/** Tool-calling loop on the local model. Same contract as the Gemini agent. */
export async function ollamaAgent(messages, { system, tools, runTool, emit = () => {}, signal = null, maxSteps = 8, onTool = () => {} }) {
  const conv = [{ role: "system", content: system }, ...toGeminiContents(messages).map((c) => ({ role: c.role === "model" ? "assistant" : "user", content: c.parts.map((p) => p.text || "").join("\n") }))];
  const defs = tools.map((t) => ({ type: "function", function: { name: t.name, description: String(t.description || "").slice(0, 1000), parameters: t.input_schema || { type: "object", properties: {} } } }));
  for (let step = 0; step < maxSteps; step++) {
    const m = await chat({ messages: conv, tools: defs }, { signal });
    conv.push(m);
    const calls = m.tool_calls || [];
    if (!calls.length) {
      const text = String(m.content || "").trim() || "…";
      emit({ type: "ai.delta", text });
      messages.push({ role: "assistant", content: [{ type: "text", text }] });
      emit({ type: "ai.done", model: `ollama:${model()}` });
      return "done";
    }
    for (const c of calls) {
      const name = c.function?.name, args = c.function?.arguments || {};
      emit({ type: "ai.tool", name, input: args });
      onTool(name);
      const r = await runTool(name, typeof args === "string" ? JSON.parse(args || "{}") : args);
      log(r.isError ? "warn" : "ai", "ai", `⚙ ${name}${r.isError ? " ✗" : " ✓"} (Ollama)`);
      emit({ type: "ai.tool_result", name, ok: !r.isError });
      conv.push({ role: "tool", content: String(r.content).slice(0, 8000), tool_name: name });
    }
    emit({ type: "ai.break" });
  }
  emit({ type: "ai.done" });
  return "done";
}
