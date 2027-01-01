// Claude: real costs, a chat that survives a cut-off tool request and a changed style. Ollama: a window that fits.
import { mockServer } from "../connection-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";

const seen = [], replies = [];
const claude = await mockServer((r, res) => {
  const body = r.json;
  seen.push(body);
  const { content, stop_reason = "end_turn" } = replies.shift();
  res.writeHead(200, { "content-type": "text/event-stream" });
  const ev = (type, d) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`);
  ev("message_start", { message: { id: "m", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage: { input_tokens: 100, output_tokens: 1, cache_creation_input_tokens: 1000, cache_read_input_tokens: 0 } } });
  content.forEach((b, index) => {
    const start = b.type === "text" ? { type: "text", text: "" } : b.type === "thinking" ? { type: "thinking", thinking: "", signature: "" } : { type: "tool_use", id: b.id, name: b.name, input: {} };
    ev("content_block_start", { index, content_block: start });
    if (b.type === "text") ev("content_block_delta", { index, delta: { type: "text_delta", text: b.text } });
    if (b.type === "thinking") ev("content_block_delta", { index, delta: { type: "signature_delta", signature: "sig" } });
    if (b.type === "tool_use") ev("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: "{}" } });
    ev("content_block_stop", { index });
  });
  ev("message_delta", { delta: { stop_reason, stop_sequence: null }, usage: { output_tokens: 50 } });
  ev("message_stop", {});
  res.end();
});
Object.assign(process.env, { ANTHROPIC_API_KEY: "sk-ant-test-0000000000000000", ANTHROPIC_BASE_URL: claude.url, NEXORA_AI_ALLOW_PAID: "true", NEXORA_AI_PROVIDER: "claude-only", NEXORA_MODEL: "claude-opus-5-5" });
const ai = await import("../../server/ai.js");
const { contextFor } = await import("../../server/ai-ollama.js");
after(() => {
  claude.close();
  setTimeout(() => process.exit(), 200).unref();
});
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} ≠ ${b}`);

test("the cost follows the model that answered and counts cache writes", () => {
  const u = { input_tokens: 1e6, output_tokens: 1e6 };
  near(ai.claudeUsd("claude-opus-5-5", u), 24);
  near(ai.claudeUsd("claude-opus-4-8", u), 30);
  near(ai.claudeUsd("claude-sonnet-5-6", u), 12);
  near(ai.claudeUsd("claude-haiku-5-5", { input_tokens: 1000, output_tokens: 1000 }), 0.0006);
  near(ai.claudeUsd("claude-haiku-5-5", u), 3);
  near(ai.claudeUsd("claude-opus-5-5", { cache_creation_input_tokens: 1e6, cache_read_input_tokens: 1e6 }), 5.2);
  assert.ok(ai.claudeUsd("something-new", u) >= 60, "an unknown model is never counted too low");
});
test("a tool request cut off by the length limit does not break the chat", async () => {
  const history = [];
  replies.push({ content: [{ type: "text", text: "Започвам" }, { type: "tool_use", id: "t1", name: "tasks_list" }], stop_reason: "max_tokens" });
  assert.match(await ai.askAgent({ text: "едно", history }), /Започвам[\s\S]*лимита/);
  replies.push({ content: [{ type: "text", text: "Ето" }] });
  assert.equal(await ai.askAgent({ text: "две", history }), "Ето");
  assert.ok(!JSON.stringify(seen.at(-1).messages).includes('"tool_use"'), "no tool request without a result");
  near(ai.aiStatus().usage.estCostUsd, +(2 * ((100 * 4 + 1000 * 5 + 50 * 20) / 1e6)).toFixed(4));
});
test("thinking is sent back unchanged, and left out once the instructions change", async () => {
  const history = [];
  const thought = { content: [{ type: "thinking" }, { type: "text", text: "А" }] };
  replies.push(thought, thought, thought);
  await ai.askAgent({ text: "1", history, addendum: "one" });
  await ai.askAgent({ text: "2", history, addendum: "one" });
  assert.equal(seen.at(-1).messages[1].content[0].type, "thinking");
  await ai.askAgent({ text: "3", history, addendum: "two" });
  const old = seen.at(-1).messages.filter((m) => m.role === "assistant");
  assert.deepEqual(old.map((m) => m.content.map((b) => b.type)), [["text"], ["text"]]);
});
test("Ollama gets a context window that fits the instructions", () => {
  assert.equal(contextFor({ messages: [{ role: "user", content: "hi" }] }), 8192);
  assert.equal(contextFor({ messages: [{ role: "user", content: "я".repeat(20_000) }] }), 16384);
  assert.equal(contextFor({ messages: [{ role: "user", content: "x", images: ["a".repeat(500_000)] }] }), 8192, "a picture is not counted as text");
  process.env.NEXORA_OLLAMA_CTX = "4096";
  assert.equal(contextFor({ messages: [] }), 4096);
  delete process.env.NEXORA_OLLAMA_CTX;
});
