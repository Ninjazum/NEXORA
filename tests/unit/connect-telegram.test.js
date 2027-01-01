// Telegram: a token from .env, pairing, /stop while the AI is still answering, a second bot after the first, conflicts.
import { mockServer } from "../connection-env.js";
import { test, after } from "node:test";
import assert from "node:assert/strict";

const A = `111:${"a".repeat(35)}`, B = `222:${"b".repeat(35)}`;
const bots = { [A]: { queue: [], sent: [], polls: 0 }, [B]: { queue: [], sent: [], polls: 0 } };
let n = 1, conflict = null, limit = false;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, what) => {
  for (let i = 0; i < 160; i++) {
    if (await f()) return;
    await wait(25);
  }
  throw new Error(`timeout: ${what || f}`);
};
const say = (t, text) => bots[t].queue.push({ update_id: n++, message: { message_id: n, chat: { id: 42, type: "private" }, from: { first_name: "Owner" }, text } });
const tg = await mockServer(async (r) => {
  const [, token, method] = r.path.match(/^\/bot([^/]+)\/(\w+)$/);
  const b = bots[token], err = (status, description, parameters) => ({ status, ok: false, error_code: status, description, parameters });
  if (!b) return err(401, "Unauthorized");
  if (method === "getMe") return { ok: true, result: { username: token === A ? "bot_a" : "bot_b" } };
  if (method === "sendMessage") {
    if (limit) return (limit = false), err(429, "Too Many Requests", { retry_after: 1 });
    b.sent.push(r.json.text);
  }
  if (method === "getUpdates") {
    b.polls++;
    if (conflict) return err(409, conflict);
    b.queue = b.queue.filter((u) => u.update_id >= r.json.offset);
    for (let i = 0; i < 20 && !b.queue.length; i++) await wait(20);
    return { ok: true, result: b.queue };
  }
  return { ok: true, result: true };
});
// a local model that answers only when the test lets it
let release;
const ollama = await mockServer(async (r) => {
  if (r.path === "/api/tags") return { models: [{ name: "slow" }] };
  await new Promise((done) => (release = done));
  return { model: "slow", message: { role: "assistant", content: "бавен отговор" } };
});
Object.assign(process.env, { NEXORA_TELEGRAM_MOCK: tg.url, TELEGRAM_BOT_TOKEN: A, NEXORA_OLLAMA_URL: ollama.url, NEXORA_OLLAMA_MODEL: "slow", NEXORA_AI_PROVIDER: "ollama-only" });
const T = await import("../../server/telegram.js");
const { getPolicy } = await import("../../server/core/policy.js");
after(() => {
  T.disconnectTelegram();
  tg.close();
  ollama.close();
  setTimeout(() => process.exit(), 200).unref();
});

test("the token from .env works without the settings screen; pairing with the code", async () => {
  T.startTelegram();
  await until(() => T.telegramStatus().bot === "bot_a", "bot name");
  say(A, `/start ${T.telegramStatus().pairCode}`);
  await until(() => T.telegramStatus().paired, "paired");
});
test("/stop works while the AI is still answering", async () => {
  say(A, "Напиши ми дълъг анализ");
  await until(() => release, "the model was asked");
  say(A, "/stop тест");
  await until(() => bots[A].sent.some((t) => /EMERGENCY STOP е активен/.test(t)), "stopped");
  assert.ok(!bots[A].sent.some((t) => /бавен отговор/.test(t)), "the answer is still being written");
  assert.ok(JSON.stringify(getPolicy()).includes("тест") || getPolicy().emergencyStop || getPolicy().stopped, "stop is set");
  release();
  await until(() => bots[A].sent.some((t) => /бавен отговор/.test(t)), "answer");
});
test("too many messages: waits as long as Telegram says, nothing is lost", async () => {
  limit = true;
  await T.sendOwner("след изчакване");
  assert.ok(bots[A].sent.includes("след изчакване"));
});
test("the same bot used elsewhere is explained, and clears by itself", async () => {
  conflict = "Conflict: terminated by other getUpdates request";
  await until(() => /друга програма/.test(T.telegramStatus().error || ""), "explained");
  conflict = null;
  await until(() => !T.telegramStatus().error, "cleared");
});
test("a wrong token changes nothing; a new bot takes over at once and must be paired", async () => {
  await assert.rejects(T.connectTelegram(`333:${"c".repeat(35)}`), (e) => /не познава/.test(e.message) && !e.message.includes("ccc"));
  assert.equal(T.telegramStatus().paired, true);
  T.disconnectTelegram();
  const s = await T.connectTelegram(B);
  assert.equal(s.paired, false);
  await until(() => bots[B].polls > 1, "the new bot is heard");
  const before = bots[A].polls;
  await wait(600);
  assert.ok(bots[A].polls <= before + 1, "the old loop has ended");
  assert.equal(T.telegramStatus().polling, true);
});
