// Google Gemini — the fallback AI provider (REST, no SDK). Used when Anthropic has no key, no credit, or is down,
// or first when NEXORA_AI_PROVIDER=gemini. Same capabilities NEXORA needs: plain text, schema-checked JSON and a
// tool-calling agent loop (function calling). A chain of models is tried in order: an overloaded (503), rate-limited
// (429) or slow model hands over to the next one.
import { z } from "zod";
import { bus, log } from "./bus.js";
import { geminiChain, geminiModelsReady, noteGeminiRequest, noteGeminiRefusal, quotaResetAt, QuotaError, withSlot, setDiscovered, setConfigured, gatewaySettings, stats } from "./ai-gateway.js";
import { noteModelUse } from "./ai-receipts.js";

const BASE = () => process.env.NEXORA_GEMINI_URL || "https://generativelanguage.googleapis.com/v1beta";
const key = () => String(process.env.GEMINI_API_KEY || "").trim();
export const geminiEnabled = () => key().length > 10;
// the model chain comes from the AI Gateway: your list, or the models your key really has (discovered)
export const geminiModels = () => geminiChain();
setConfigured("gemini", () => geminiEnabled());

/** Ask Google which models this key can use (free, cached by the gateway; refreshed every 12 h). */
export async function discoverGeminiModels() {
  if (!geminiEnabled()) return [];
  const res = await fetch(`${BASE()}/models?pageSize=300`, { headers: { "x-goog-api-key": key() }, signal: AbortSignal.timeout(15000) });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new GeminiError(`списъкът с модели: ${j?.error?.message || res.status}`, res.status);
  const names = (j.models || []).filter((m) => (m.supportedGenerationMethods || []).includes("generateContent")).map((m) => m.name.replace(/^models\//, ""));
  setDiscovered(names);
  return names;
}
// Estimated $ per million tokens (input, output) for the spend ledger — set NEXORA_GEMINI_PRICE="in,out" to your plan's prices.
const PRICE = () => {
  const [i, o] = String(process.env.NEXORA_GEMINI_PRICE || "0.5,3").split(",").map(Number);
  return { in: Number.isFinite(i) ? i : 0.5, out: Number.isFinite(o) ? o : 3 };
};
const TIMEOUT_MS = () => Number(process.env.NEXORA_GEMINI_TIMEOUT_MS) || 25000;
// a model that was overloaded, out of quota or too slow is skipped for a while, so the next call goes straight to one that works

export class GeminiError extends Error {
  constructor(message, status = 0) {
    super(message);
    this.status = status;
  }
}
export const geminiUsage = { input: 0, output: 0, requests: 0, lastModel: null };

/** One generateContent call, walking the model chain. Returns { content, parts, text, model }. */
export function geminiGenerate(body, opts = {}) {
  return withSlot("gemini", () => generateOnce(body, opts));
}
async function generateOnce(body, { signal = null, feature = null } = {}) {
  if (!geminiEnabled()) throw new GeminiError("няма GEMINI_API_KEY", 401);
  let last = null;
  // only models inside their quota (RPM / TPM / RPD) and not cooling down after a refusal
  const est = Math.ceil(JSON.stringify(body).length / 4) + 1000;
  const ready = geminiModelsReady(est);
  if (!ready.length) {
    stats.quotaWaits++;
    const at = quotaResetAt();
    throw new QuotaError(`Безплатната квота на Gemini е изчерпана${at ? ` до ${new Date(at).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit" })}` : " за момента"} — задачата ще се повтори по-късно.`, at);
  }
  for (const model of ready) {
    const ctl = AbortSignal.timeout(TIMEOUT_MS());
    let res, j;
    try {
      res = await fetch(`${BASE()}/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key() },
        body: JSON.stringify(body),
        signal: signal ? AbortSignal.any([signal, ctl]) : ctl,
      });
      j = await res.json().catch(() => ({}));
    } catch (err) {
      if (signal?.aborted) throw err;
      last = new GeminiError(`${model}: ${err.name === "TimeoutError" ? "не отговори навреме" : err.message}`, 0);
      if (feature) throw last; // a slow feature request must not cool the model down either
      noteGeminiRefusal(model, 0);
      continue; // slow / network → next model
    }
    if (!res.ok) {
      const msg = j?.error?.message || `HTTP ${res.status}`;
      last = new GeminiError(`${model}: ${msg}`.slice(0, 300), res.status);
      // a refused FEATURE (e.g. Google Search grounding has no free quota on this key) must not cool the model down
      // for normal requests — the caller handles it and nothing else is affected
      if (feature) {
        last.feature = feature;
        throw last;
      }
      if ([429, 500, 503, 504, 404].includes(res.status)) {
        noteGeminiRefusal(model, res.status, j?.error || {});
        continue;
      } // overloaded, out of quota or retired → next model
      throw last; // 400 / 401 / 403: the request or the key is wrong — another model will not help
    }
    const cand = j.candidates?.[0];
    if (!cand?.content) {
      const why = j.promptFeedback?.blockReason || cand?.finishReason || "празен отговор";
      throw new GeminiError(`Gemini не отговори (${why}).`, 200);
    }
    const u = j.usageMetadata || {};
    const inTok = u.promptTokenCount || 0, outTok = (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
    geminiUsage.input += inTok;
    geminiUsage.output += outTok;
    geminiUsage.requests++;
    geminiUsage.lastModel = j.modelVersion || model;
    noteGeminiRequest(model, inTok + outTok);
    noteModelUse({ provider: "gemini", model: j.modelVersion || model, tokensIn: inTok, tokensOut: outTok, usd: gatewaySettings().geminiTier === "paid" ? (inTok * PRICE().in + outTok * PRICE().out) / 1e6 : 0 });
    stats.byProvider.gemini++;
    // the free tier costs nothing: only a paid tier goes into the money budget
    if (gatewaySettings().geminiTier === "paid") bus.emit("ai.spend", (inTok * PRICE().in + outTok * PRICE().out) / 1e6);
    const parts = cand.content.parts || [];
    return { content: cand.content, parts, text: parts.filter((p) => p.text && !p.thought).map((p) => p.text).join(""), model: j.modelVersion || model, finish: cand.finishReason, grounding: cand.groundingMetadata || null };
  }
  if (last?.status === 429 && !geminiModelsReady().length) throw new QuotaError(`Безплатната квота на Gemini е изчерпана — задачата ще се повтори по-късно.`, quotaResetAt());
  throw last || new GeminiError("няма наличен Gemini модел", 503);
}

/** JSON Schema Gemini accepts (draft-07-ish subset, no $schema). */
function schemaOf(zodSchema) {
  const s = z.toJSONSchema(zodSchema, { target: "draft-7" });
  const strip = (o) => {
    if (Array.isArray(o)) return o.map(strip);
    if (!o || typeof o !== "object") return o;
    const out = {};
    for (const [k, v] of Object.entries(o)) if (k !== "$schema") out[k] = strip(v);
    return out;
  };
  return strip(s);
}

export async function geminiText(prompt, { system = "", maxTokens = 6000 } = {}) {
  const r = await geminiGenerate({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { maxOutputTokens: maxTokens } });
  return r.text.trim();
}

/** An image + a question → schema-checked JSON (Screen Vision). image: { mime, data(base64) }. */
export async function geminiVision(prompt, image, schema, { system = "", maxTokens = 4000 } = {}) {
  const r = await geminiGenerate({
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: [{ role: "user", parts: [{ inlineData: { mimeType: image.mime, data: image.data } }, { text: prompt }] }],
    generationConfig: { maxOutputTokens: maxTokens, responseMimeType: "application/json", responseJsonSchema: schemaOf(schema) },
  });
  let data;
  try {
    data = JSON.parse(r.text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new GeminiError("Gemini върна невалиден JSON.", 200);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new GeminiError("Gemini върна отговор в неочакван формат.", 200);
  return parsed.data;
}

/** Schema-checked JSON: Gemini's structured output, then validated with the same zod schema as for Claude. */
export async function geminiStructured(prompt, schema, { system = "", maxTokens = 8000 } = {}) {
  const r = await geminiGenerate({
    ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}),
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: { maxOutputTokens: maxTokens, responseMimeType: "application/json", responseJsonSchema: schemaOf(schema) },
  });
  let data;
  try {
    data = JSON.parse(r.text.replace(/^```(?:json)?\s*|\s*```$/g, ""));
  } catch {
    throw new GeminiError("Gemini върна невалиден JSON.", 200);
  }
  const parsed = schema.safeParse(data);
  if (!parsed.success) throw new GeminiError(`Gemini върна отговор в неочакван формат: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`, 200);
  return parsed.data;
}

/**
 * Convert the Claude-format conversation (strings, text / tool_use / tool_result blocks) to Gemini contents,
 * so a chat can switch provider in the middle without losing its history.
 */
export function toGeminiContents(messages) {
  const names = new Map();
  const out = [];
  for (const m of messages) {
    if (m.gemini) {
      out.push(m.gemini); // a turn Gemini produced itself (keeps its thought signatures)
      continue;
    }
    const role = m.role === "assistant" ? "model" : "user";
    const parts = [];
    for (const b of typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content || []) {
      if (b.type === "text" && b.text) parts.push({ text: b.text });
      else if (b.type === "tool_use") {
        names.set(b.id, b.name);
        parts.push({ text: `[извиках инструмент ${b.name}]` });
      } else if (b.type === "tool_result") {
        const c = typeof b.content === "string" ? b.content : JSON.stringify(b.content);
        parts.push({ text: `[резултат от ${names.get(b.tool_use_id) || "инструмент"}]: ${c.slice(0, 4000)}` });
      }
    }
    if (!parts.length) continue;
    if (out.length && out.at(-1).role === role && !out.at(-1).__sealed) out.at(-1).parts.push(...parts);
    else out.push({ role, parts });
  }
  return out;
}

/**
 * Tool-calling agent loop. tools: [{ name, description, input_schema }], runTool(name, input) → { content, isError }.
 * Appends to `messages` in a form both providers can read back. emit: the same events as the Claude loop.
 */
export async function geminiAgent(messages, { system, tools, runTool, emit = () => {}, signal = null, maxSteps = 10, onTool = () => {}, parallel = null }) {
  const declarations = tools.map((t) => ({ name: t.name, description: String(t.description || "").slice(0, 1000), parametersJsonSchema: t.input_schema || { type: "object", properties: {} } }));
  const contents = toGeminiContents(messages);
  for (let step = 0; step < maxSteps; step++) {
    const r = await geminiGenerate({ systemInstruction: { parts: [{ text: system }] }, contents, ...(declarations.length ? { tools: [{ functionDeclarations: declarations }] } : {}), generationConfig: { maxOutputTokens: 8000 } }, { signal });
    const calls = r.parts.filter((p) => p.functionCall);
    contents.push(r.content);
    if (!calls.length) {
      const text = r.text.trim() || "…";
      emit({ type: "ai.delta", text });
      messages.push({ role: "assistant", content: [{ type: "text", text }] });
      emit({ type: "ai.done", model: r.model });
      return "done";
    }
    if (r.text.trim()) emit({ type: "ai.delta", text: r.text.trim() + "\n\n" });
    const one = async (p) => {
      const { name, args, id } = p.functionCall;
      emit({ type: "ai.tool", name, input: args });
      onTool(name);
      const res = await runTool(name, args || {});
      log(res.isError ? "warn" : "ai", "ai", `⚙ ${name}${res.isError ? " ✗ " + String(res.content).slice(0, 120) : " ✓"} (Gemini)`);
      emit({ type: "ai.tool_result", name, ok: !res.isError });
      let response;
      try {
        response = JSON.parse(res.content);
      } catch {
        response = { result: res.content };
      }
      if (typeof response !== "object" || Array.isArray(response) || response === null) response = { result: response };
      return { functionResponse: { name, ...(id ? { id } : {}), response: res.isError ? { error: response } : response } };
    };
    // read-only lookups requested together run in parallel; anything that changes something runs one by one, in order
    let responses;
    if (parallel && calls.length > 1 && calls.every((p) => parallel(p.functionCall.name))) responses = await Promise.all(calls.map(one));
    else {
      responses = [];
      for (const p of calls) responses.push(await one(p));
    }
    contents.push({ role: "user", parts: responses });
    emit({ type: "ai.break" });
  }
  // the tool budget is used up: one last answer WITHOUT tools, honest about what is missing
  contents.push({ role: "user", parts: [{ text: "[system] The tool-call budget for this turn is used up. Answer now with what you have found, say clearly what is still missing or unverified, and do not invent anything." }] });
  const r = await geminiGenerate({ systemInstruction: { parts: [{ text: system }] }, contents, generationConfig: { maxOutputTokens: 6000 } }, { signal });
  const text = r.text.trim() || "Не успях да завърша задачата в лимита на инструментите.";
  emit({ type: "ai.delta", text });
  messages.push({ role: "assistant", content: [{ type: "text", text }] });
  emit({ type: "ai.done", model: r.model });
  return "done";
}

export function describeGeminiError(err) {
  if (err.status === 401 || err.status === 403) return "Gemini ключът е невалиден или няма достъп (провери GEMINI_API_KEY).";
  if (err.status === 429) return "Gemini: изчерпана квота — изчакай или включи плащане в Google AI Studio.";
  if (err.status === 503) return "Gemini моделите са претоварени в момента — опитай пак след малко.";
  return `Gemini: ${err.message}`;
}

// ── images (Gemini image models) ──────────────────────────────
export const geminiImageModels = () => String(process.env.NEXORA_GEMINI_IMAGE_MODELS || "gemini-3.1-flash-image,gemini-3.1-flash-lite-image").split(",").map((s) => s.trim()).filter(Boolean);
/**
 * Generate one image. ref: optional { mime, data (base64) } — the product photo the model must keep faithful.
 * Returns { mime, data: Buffer, model }. Throws GeminiError (429 = image generation needs a paid plan).
 */
export async function geminiImage({ prompt, ref = null, aspect = "1:1" }) {
  if (!geminiEnabled()) throw new GeminiError("няма GEMINI_API_KEY", 401);
  let last = null;
  for (const model of geminiImageModels()) {
    let res, j;
    try {
      res = await fetch(`${BASE()}/models/${encodeURIComponent(model)}:generateContent`, {
        method: "POST",
        headers: { "content-type": "application/json", "x-goog-api-key": key() },
        body: JSON.stringify({ contents: [{ role: "user", parts: [...(ref ? [{ inlineData: { mimeType: ref.mime, data: ref.data } }] : []), { text: prompt }] }], generationConfig: { responseModalities: ["IMAGE"], imageConfig: { aspectRatio: aspect } } }),
        signal: AbortSignal.timeout(90000),
      });
      j = await res.json().catch(() => ({}));
    } catch (err) {
      last = new GeminiError(`${model}: ${err.message}`, 0);
      continue;
    }
    if (!res.ok) {
      last = new GeminiError(`${model}: ${j?.error?.message || `HTTP ${res.status}`}`.slice(0, 300), res.status);
      if ([429, 500, 503, 504, 404].includes(res.status)) continue;
      throw last;
    }
    const img = (j.candidates?.[0]?.content?.parts || []).find((p) => p.inlineData?.data);
    if (!img) throw new GeminiError(`Gemini не върна изображение (${j.candidates?.[0]?.finishReason || j.promptFeedback?.blockReason || "празно"}).`, 200);
    geminiUsage.requests++;
    bus.emit("ai.spend", Number(process.env.NEXORA_GEMINI_IMAGE_PRICE || 0.04));
    return { mime: img.inlineData.mimeType || "image/png", data: Buffer.from(img.inlineData.data, "base64"), model: j.modelVersion || model };
  }
  if (last?.status === 429) throw new GeminiError("Генерирането на снимки с Gemini изисква платен план (включи плащане в Google AI Studio) — дотогава ползвай конструктора на снимки.", 429);
  throw last || new GeminiError("няма наличен модел за снимки", 503);
}

// ── Google Search grounding (used by the Web Research Engine) ─────────────
/**
 * One grounded request: Gemini searches Google and answers; we keep the sources it cites.
 * Returns { text, queries: [..], sources: [{ uri, title, snippet }] }. The source URIs are Google redirect links —
 * the research engine resolves them to the real pages. Throws GeminiError when the model or tier does not support it.
 */
export async function geminiGroundedSearch(query, { signal = null } = {}) {
  const r = await withSlot("gemini", () => generateOnce(
    {
      contents: [{ role: "user", parts: [{ text: `Search the web for the most recent, reliable information about: ${query}\nAnswer in 3-6 short factual sentences with dates. Say when sources disagree or when nothing current is found.` }] }],
      tools: [{ google_search: {} }],
      generationConfig: { maxOutputTokens: 1500 },
    },
    { signal, feature: "grounding" },
  ));
  const g = r.grounding || {};
  const chunks = (g.groundingChunks || []).map((c) => c.web).filter((w) => w?.uri);
  if (!chunks.length) throw new GeminiError("Gemini не върна източници (търсенето в Google не е налично за този модел или план)", 200);
  const snippets = new Map();
  for (const s of g.groundingSupports || []) for (const i of s.groundingChunkIndices || []) if (!snippets.has(i)) snippets.set(i, s.segment?.text || "");
  return { text: r.text.trim(), queries: g.webSearchQueries || [], sources: chunks.map((w, i) => ({ uri: w.uri, title: w.title || "", snippet: snippets.get(i) || "" })), model: r.model };
}
