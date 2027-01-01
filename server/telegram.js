// Telegram bot: talk to NEXORA from your phone and receive briefings/alerts.
// Security: only ONE chat is allowed — you pair it by sending "/start <code>" with the code shown in NEXORA.
// Every other chat gets a polite refusal and an entry in the security audit log.
import crypto from "node:crypto";
import { secureJsonFile } from "./jsonfile.js";
import { bus, log } from "./bus.js";
import { audit } from "./audit.js";
import { askAgent } from "./ai.js";
import { handleAiCommand } from "./ai-shelf.js";
import { setTelegramSender, setTelegramReady, runPlaybook, PLAYBOOKS } from "./agents.js";
import { answerFromText, openDecisions } from "./core/decisions.js";
import { addTask, listTasks, todayStats } from "./tasks.js";
import { remember } from "./brain.js";
import { listApprovals, decideApproval, emergencyStop } from "./core/policy.js";

const API = () => process.env.NEXORA_TELEGRAM_MOCK || "https://api.telegram.org";
const st = secureJsonFile("telegram.json", { token: process.env.TELEGRAM_BOT_TOKEN || null, ownerChatId: null, ownerName: null, pairCode: null, offset: 0, bot: null, notify: true, envToken: null });

let polling = false;
let run = 0; // each start gets a number; a loop whose number is old stops by itself
let problem = null;
const history = []; // owner conversation with the assistant (append-only)

// .env wins when its token is new: added after the first start, or changed. A bot you disconnected here stays disconnected.
const fromEnv = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
if (fromEnv && !fromEnv.startsWith("PASTE_") && fromEnv !== st.get().envToken) {
  if (fromEnv !== st.get().token) Object.assign(st.get(), { token: fromEnv, ownerChatId: null, ownerName: null, bot: null, offset: 0, pairCode: null });
  st.get().envToken = fromEnv;
  st.save();
}

const newCode = () => String(crypto.randomInt(100000, 999999));
if (!st.get().pairCode && !st.get().ownerChatId) {
  st.get().pairCode = newCode();
  st.save();
}

export function telegramStatus() {
  const s = st.get();
  return { configured: Boolean(s.token), bot: s.bot, paired: Boolean(s.ownerChatId), owner: s.ownerName, pairCode: s.ownerChatId ? null : s.pairCode, polling, notify: s.notify, error: problem };
}

async function tg(method, body, { token = st.get().token } = {}) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(`${API()}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body || {}),
      signal: AbortSignal.timeout(method === "getUpdates" ? 40000 : 15000),
    }).catch((err) => {
      throw new Error(`Telegram ${method}: няма връзка (${err.cause?.code || err.name})`); // never the address: it holds the token
    });
    const data = await res.json().catch(() => ({}));
    if (data.ok) return data.result;
    const code = data.error_code || res.status;
    // too many messages: Telegram says how long to wait
    const wait = Number(data.parameters?.retry_after);
    if (code === 429 && wait > 0 && wait <= 60 && attempt < 3) {
      await new Promise((r) => setTimeout(r, wait * 1000));
      continue;
    }
    throw Object.assign(new Error(`Telegram ${method}: ${data.description || res.status}`), { code });
  }
}

export async function sendOwner(text) {
  const s = st.get();
  if (!s.token || !s.ownerChatId || !s.notify) return;
  const chunks = String(text).match(/[\s\S]{1,3900}/g) || [""];
  for (const c of chunks) if (c.trim()) await tg("sendMessage", { chat_id: s.ownerChatId, text: c, link_preview_options: { is_disabled: true } }).catch((e) => log("warn", "telegram", e.message));
}
setTelegramSender(sendOwner);
setTelegramReady(() => Boolean(st.get().token && st.get().ownerChatId && polling));

export async function connectTelegram(token) {
  token = String(token || "").trim();
  if (!/^\d+:[\w-]{30,}$/.test(token)) throw new Error("Токенът от @BotFather изглежда така: 123456789:AA…");
  const me = await tg("getMe", {}, { token }).catch((err) => {
    throw err.code === 401 || err.code === 404 ? new Error("Telegram не познава този токен — копирай го отново от @BotFather.") : err;
  });
  await tg("deleteWebhook", {}, { token }).catch(() => {}); // you chose this bot for NEXORA; a webhook of another tool would keep its messages
  const same = st.get().token === token;
  Object.assign(st.get(), { token, bot: me.username, ...(same ? {} : { ownerChatId: null, ownerName: null, offset: 0 }) });
  st.get().pairCode = st.get().ownerChatId ? null : newCode();
  st.save();
  audit("info", "telegram", `Telegram бот @${me.username} е свързан`);
  log("ok", "telegram", `Бот @${me.username} е свързан${st.get().ownerChatId ? "" : " — сдвои чата си с кода от NEXORA"}`);
  startTelegram();
  return telegramStatus();
}

export function disconnectTelegram() {
  run++; // the loop that is waiting for messages ends by itself
  polling = false;
  problem = null;
  Object.assign(st.get(), { token: null, ownerChatId: null, ownerName: null, bot: null, pairCode: newCode() });
  st.save();
  audit("info", "telegram", "Telegram ботът е изключен");
}

export function unpairTelegram() {
  Object.assign(st.get(), { ownerChatId: null, ownerName: null, pairCode: newCode() });
  st.save();
  audit("info", "telegram", "Telegram чатът е разкачен");
}

export function setTelegramNotify(on) {
  st.get().notify = Boolean(on);
  st.save();
}

const HELP = `NEXORA команди:
/status — live статус: връзки, какво работи, какво чака теб
/brief — дневен брифинг
/tasks — отворените задачи
/task <текст> — нова задача
/remember <текст> — запиши в Мозъка
/run — списък с playbooks · /run <id> — пусни
/approvals — чакащи одобрения · /approve <id> · /reject <id>
/reshenia — въпроси и избори към теб · /reshi <код> <номер или текст>
/stop <причина> — EMERGENCY STOP
/new — нов разговор
Всичко друго е съобщение към AI асистента.`;

async function handle(msg) {
  const s = st.get();
  const chatId = msg.chat?.id;
  const text = String(msg.text || "").trim();
  if (!chatId || !text) return;
  const name = [msg.from?.first_name, msg.from?.last_name].filter(Boolean).join(" ") || msg.from?.username || "?";

  if (!s.ownerChatId) {
    const m = text.match(/^\/start\s+(\d{6})$/);
    if (m && m[1] === s.pairCode) {
      Object.assign(s, { ownerChatId: chatId, ownerName: name, pairCode: null });
      st.save();
      audit("info", "telegram", `Telegram чатът на ${name} е сдвоен`);
      log("ok", "telegram", `Сдвоен с ${name}`);
      bus.emit("telegram.state");
      return tg("sendMessage", { chat_id: chatId, text: `✅ Свързан с NEXORA.\n\n${HELP}` });
    }
    audit("warn", "telegram", `Опит за сдвояване от ${name} (chat ${chatId}) с грешен код`);
    return tg("sendMessage", { chat_id: chatId, text: "Изпрати /start <код> с кода от NEXORA › Защита › Telegram." });
  }
  if (chatId !== s.ownerChatId) {
    audit("alert", "telegram", `Съобщение от непознат чат ${chatId} (${name}) — игнорирано`);
    return tg("sendMessage", { chat_id: chatId, text: "Този бот е частен." });
  }

  log("info", "telegram", `${name}: ${text.slice(0, 80)}`);
  if (text === "/help" || text === "/start") return sendOwner(HELP);
  if (text === "/new") return later(() => {
    history.length = 0; // after the answer being written now, which still adds to it
    return sendOwner("Нов разговор.");
  });
  if (text === "/status") {
    const { liveStatus, statusText } = await import("./status/live.js");
    return sendOwner(statusText(await liveStatus()));
  }
  if (text === "/tasks") {
    const open = listTasks().filter((t) => t.status !== "done");
    const ts = todayStats();
    return sendOwner(`Задачи днес: ${ts.done}/${ts.total}\n` + (open.map((t) => `• ${t.title}${t.priority === "high" ? " ❗" : ""}`).join("\n") || "Няма отворени задачи."));
  }
  if (text.startsWith("/task ")) {
    const t = addTask({ title: text.slice(6).trim(), createdBy: "Telegram" });
    return sendOwner(`➕ ${t.title}`);
  }
  if (text.startsWith("/remember ")) {
    remember("decisions", text.slice(10).trim(), "Ти (Telegram)");
    return sendOwner("🧠 Записано в Мозъка.");
  }
  if (text === "/approvals") {
    const p = listApprovals("pending", 20);
    return sendOwner(p.length ? p.map((a) => `✋ ${a.id} — ${a.title}\n   ${a.details?.reason ?? ""}`).join("\n") : "Няма чакащи одобрения.");
  }
  // Decision Center: /reshi <код> <номер или текст> · /reshenia — what waits for you
  if (/^\/(reshi|решение|decide)\s/i.test(text)) {
    try {
      const d = answerFromText(text, "Telegram");
      return sendOwner(`✅ Записано: ${d.title}\n→ ${d.answer.label || d.answer.text}`);
    } catch (err) {
      return sendOwner(`⚠️ ${err.message}`);
    }
  }
  if (text === "/reshenia" || text === "/decisions") {
    const o = openDecisions();
    return sendOwner(o.length ? o.map((d) => `❓ ${d.code} — ${d.title}${d.options.length ? "\n" + d.options.map((x, i) => `   ${i + 1}. ${x.label}`).join("\n") : ""}`).join("\n\n") : "Няма чакащи решения.");
  }
  const dec = text.match(/^\/(approve|reject)\s+(\w+)$/);
  if (dec) {
    try {
      const a = decideApproval(dec[2], dec[1] === "approve", "Telegram");
      return sendOwner(`${dec[1] === "approve" ? "✅ Одобрено" : "❌ Отказано"}: ${a.title}`);
    } catch (err) {
      return sendOwner(`⚠️ ${err.message}`);
    }
  }
  if (text.startsWith("/stop")) {
    await emergencyStop(text.slice(5).trim() || "от Telegram", { by: "Telegram" });
    return sendOwner("🛑 EMERGENCY STOP е активен. Възобновяваш от Autopilot в NEXORA.");
  }
  if (text === "/run") return sendOwner(PLAYBOOKS.map((p) => `${p.id} — ${p.name}`).join("\n"));
  if (text === "/brief" || text.startsWith("/run ")) return later(async () => {
    const id = text === "/brief" ? "assistant.briefing" : text.slice(5).trim();
    await sendOwner(`⏳ ${id}…`);
    const r = await runPlaybook(id, {}, "Telegram").catch((e) => ({ ok: false, result: e.message }));
    if (id !== "assistant.briefing" || !r.ok) return sendOwner(`${r.ok ? "✅" : "⚠️"} ${r.result}`);
    return;
  });
  const fin = text.match(/^\/(trade|crypto)\s+([a-z-]+)\s*(.*)$/i);
  if (fin) {
    const { runCommand, resultText, COMMANDS } = await import("./finance/engine.js");
    const pack = fin[1].toLowerCase(), command = fin[2].toLowerCase();
    if (!COMMANDS[pack][command]) return sendOwner(`Команди /${pack}: ${Object.keys(COMMANDS[pack]).join(", ")}`);
    if (["portfolio", "report-pdf"].includes(command)) return sendOwner("Тази команда е в NEXORA › Трейдинг › Финансов анализ.");
    return later(async () => {
      await sendOwner(`⏳ /${pack} ${command} ${fin[3]}…`);
      try {
        const res = await runCommand(pack, command, { symbols: fin[3].split(/[\s,]+/).filter(Boolean) });
        return sendOwner(resultText(pack, command, res).slice(0, 3800));
      } catch (err) {
        return sendOwner(`⚠️ ${err.message}`);
      }
    });
  }
  return later(() => answer(text, chatId));
}
// Analyses and AI answers can take minutes. They run one after another beside the message loop, in the order you wrote,
// and never hold back the next message: /stop has to work at once.
let aiQueue = Promise.resolve();
function later(fn) {
  aiQueue = aiQueue.then(fn).catch((e) => log("warn", "telegram", e.message));
}
async function answer(text, chatId) {
  const cmd = await handleAiCommand(text, { canChange: true, by: "Telegram" }).catch(() => null);
  if (cmd) return sendOwner(cmd.reply);
  await tg("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
  try {
    const answer = await askAgent({ text: `[Telegram от собственика]\n${text}`, history, label: "Telegram", addendum: "The founder is writing from Telegram on the phone: answer briefly in plain text without Markdown tables. You can create tasks (tasks_add) and save decisions to the brain (brain_remember)." });
    await sendOwner(answer || "…");
  } catch (err) {
    await sendOwner(`⚠️ ${err.message}`);
  }
}

/** Listen for messages (long polling). Starting again replaces the previous loop, also while it waits for Telegram. */
export async function startTelegram() {
  const token = st.get().token;
  if (!token) return;
  const me = ++run;
  const mine = () => me === run && st.get().token === token;
  polling = true;
  problem = null;
  bus.emit("telegram.state");
  let backoff = 1000;
  while (mine()) {
    try {
      if (!st.get().bot) {
        const name = (await tg("getMe", {}, { token })).username;
        if (!mine()) break;
        st.get().bot = name;
        st.save();
      }
      const updates = await tg("getUpdates", { offset: st.get().offset, timeout: 25, allowed_updates: ["message"] }, { token });
      if (!mine()) break;
      backoff = 1000;
      if (problem) {
        problem = null;
        bus.emit("telegram.state");
      }
      for (const u of updates) {
        st.get().offset = u.update_id + 1;
        st.save();
        if (u.message) await handle(u.message).catch((e) => log("warn", "telegram", e.message));
        if (!mine()) break;
      }
    } catch (err) {
      if (!mine()) break;
      if (err.code === 401 || err.code === 404) {
        problem = "Невалиден токен — свържи бота отново.";
        log("error", "telegram", problem);
        break;
      }
      const before = problem;
      problem = err.code === 409 && /webhook/i.test(err.message) ? "Ботът е свързан с друга услуга (webhook). Направи нов бот, или въведи токена тук отново, за да го поеме NEXORA." : err.code === 409 ? "Същият бот се ползва и от друга програма (или втора NEXORA). Спри другата или направи нов бот." : err.message;
      if (problem !== before) {
        log("warn", "telegram", problem);
        bus.emit("telegram.state");
      }
      await new Promise((r) => setTimeout(r, backoff));
      backoff = Math.min(30000, backoff * 2);
    }
  }
  if (me === run) {
    polling = false;
    bus.emit("telegram.state");
  }
}
