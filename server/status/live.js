// Live status — one snapshot of NEXORA: what is connected, what is running right now, what waits for you, money and
// trading at a glance, and the latest problems. Used by the Discord bot (a status message it keeps up to date and
// /status), Telegram (/status) and GET /api/status/live. Read-only: building it changes nothing.
import { db } from "../core/db.js";
import { recentActivity } from "../bus.js";
import { systemStats } from "../system.js";
import { gatewayStatus } from "../ai-gateway.js";
import { getDiscordState } from "../discord-bot.js";
import { mt5Status } from "../trading/mt5.js";
import { tradingState } from "../trading/engine.js";
import { getRiskConfig } from "../trading/risk.js";
import { mailStatus } from "../comms/engine.js";
import { webStatus } from "../research/web.js";
import { mcpStatus } from "../mcp/client.js";
import { sandboxStatus } from "../core/plugin-sandbox.js";
import { listStores } from "../commerce/shopify.js";
import { cjStatus } from "../commerce/suppliers.js";
import { openDecisions } from "../core/decisions.js";
import { listApprovals, getPolicy } from "../core/policy.js";
import { runningAgents } from "../core/agent-factory.js";
import { listBusinesses, businessFinance } from "../business/hub.js";

const safe = (fn, fallback = null) => {
  try {
    return fn();
  } catch {
    return fallback;
  }
};
const dur = (sec) => (sec < 3600 ? `${Math.round(sec / 60)} мин.` : sec < 86400 ? `${Math.floor(sec / 3600)} ч. ${Math.round((sec % 3600) / 60)} мин.` : `${Math.floor(sec / 86400)} д. ${Math.floor((sec % 86400) / 3600)} ч.`);

export async function liveStatus() {
  const sys = systemStats();
  const g = safe(gatewayStatus, {});
  const m = safe(mt5Status, {});
  const tg = await import("../telegram.js").then((x) => x.telegramStatus()).catch(() => ({}));
  const ws = safe(webStatus, { providers: [], today: {} });
  const mail = safe(mailStatus, {});
  const cfg = safe(getRiskConfig, {});
  const acc = safe(() => tradingState().account, null);
  const policy = safe(getPolicy, { emergency: {} });
  // health level per integration (honest, not just on/off):
  //   connected · limited (works, but degraded: a provider resting, only a fallback, waiting for pairing…) ·
  //   simulated (a test transport — nothing real happens) · error (configured, but not working) · off (not set up)
  const dc = safe(getDiscordState, {});
  const anyAiConfigured = Object.values(g.providers || {}).some((p) => p.configured);
  const aiDegraded = Object.values(g.providers || {}).some((p) => p.configured && p.down) || (g.gemini?.models || []).some((x) => x.cooldown);
  const tavily = Boolean(ws.tavilyKey || ws.braveKey);
  const cjs = safe(cjStatus, {});
  const mcp = safe(mcpStatus, { enabled: 0, tools: 0 });
  const stores = safe(() => listStores().length, 0);
  const conn = [
    { key: "ai", name: "AI", level: g.available ? (aiDegraded ? "limited" : "connected") : anyAiConfigured ? "error" : "off", detail: g.available ? `${(g.order || []).join(" → ")}${g.privacy ? ` · ${g.privacy}` : ""}${aiDegraded ? " · някой доставчик почива" : ""}` : g.why || "няма" },
    { key: "discord", name: "Discord", level: dc.status === "online" ? (dc.warning ? "limited" : "connected") : dc.status === "not_configured" ? "off" : dc.status === "connecting" ? "limited" : "error", detail: dc.status === "online" ? dc.guild || "онлайн" : dc.error || dc.status || "" },
    { key: "telegram", name: "Telegram", level: !tg.configured ? "off" : !tg.paired ? "limited" : tg.polling ? "connected" : "error", detail: tg.configured ? (tg.paired ? (tg.polling ? "свързан" : "не слуша за съобщения") : "чака сдвояване") : "не е настроен" },
    { key: "mt5", name: "MT5", level: m.ready ? "connected" : m.connected ? "limited" : "off", detail: m.connected ? (m.ready ? `${m.account?.server || ""} #${m.account?.login ?? "?"}` : m.blocked) : "EA не е свързан" },
    { key: "search", name: "Търсене", level: !(ws.providers || []).length ? "error" : ws.ddgDown && !tavily ? "error" : tavily ? "connected" : "limited", detail: (ws.providers || []).length ? `${ws.providers.join(" → ")}${tavily ? "" : " · без Tavily/Brave ключ: само DuckDuckGo, който блокира при много заявки"}${ws.ddgDown ? " · DuckDuckGo почива" : ""}` : "няма доставчик" },
    { key: "mail", name: "Имейл", level: mail.simulated ? "simulated" : mail.configured ? "connected" : mail.transport ? "error" : "off", detail: mail.simulated ? "симулация — нищо не се изпраща" : mail.configured ? mail.transport : mail.note || "не е настроен" },
    { key: "shopify", name: "Shopify", level: stores > 0 ? "connected" : "off", detail: `${stores} магазина` },
    { key: "cj", name: "CJ", level: cjs.connected ? "connected" : "off", detail: cjs.connected ? "свързан" : "не е свързан" },
    { key: "stripe", name: "Stripe", level: process.env.STRIPE_WEBHOOK_SECRET ? "limited" : "off", detail: process.env.STRIPE_WEBHOOK_SECRET ? "само входящи събития (без Checkout)" : "не е настроен" },
    { key: "mcp", name: "MCP", level: mcp.enabled > 0 ? "connected" : "off", detail: `${mcp.enabled} сървъра · ${mcp.tools} инструмента` },
  ].map((c) => ({ ...c, ok: c.level === "connected" || c.level === "limited" }));
  // running right now
  const jobs = db.prepare("SELECT type, source, started_at FROM jobs WHERE status = 'running' ORDER BY started_at").all();
  const missions = db.prepare("SELECT title, status FROM missions WHERE status IN ('running','waiting','paused') ORDER BY updated_at DESC LIMIT 8").all();
  const research = db.prepare("SELECT objective, status FROM research WHERE status IN ('queued','running','waiting') ORDER BY created_at DESC LIMIT 6").all();
  const flows = db.prepare("SELECT w.name, r.status FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id WHERE r.status IN ('running','waiting') ORDER BY r.started_at DESC LIMIT 6").all();
  const plugins = Object.entries(safe(sandboxStatus, {})).filter(([, s]) => s.ready).map(([id]) => id);
  const running = [
    ...jobs.map((j) => `⚙ ${j.type} (${j.source || "система"})`),
    ...missions.map((x) => `🎯 мисия „${x.title}“ — ${{ running: "работи", waiting: "чака", paused: "пауза" }[x.status]}`),
    ...research.map((x) => `🔎 проучване „${x.objective.slice(0, 60)}“ — ${x.status}`),
    ...safe(runningAgents, []).map((n) => `🤖 агент ${n}`),
    ...flows.map((x) => `⇶ процес „${x.name}“ — ${x.status === "waiting" ? "чака" : "работи"}`),
    ...plugins.map((p) => `🧩 плъгин ${p} (изолиран)`),
  ];
  const decisions = safe(openDecisions, []);
  const approvals = safe(() => listApprovals("pending", 50), []);
  const lpWaiting = db.prepare("SELECT COUNT(*) n FROM lp_inquiries WHERE status = 'awaiting_approval'").get().n;
  const schedules = db.prepare("SELECT COUNT(*) n FROM schedules WHERE enabled = 1").get().n;
  const problems = recentActivity(200).filter((a) => ["warn", "error"].includes(a.level)).slice(-5).reverse().map((a) => ({ at: a.ts, source: a.source, text: a.message.slice(0, 160) }));
  const businesses = safe(() => listBusinesses().map((b) => ({ name: b.name, status: b.status, net: businessFinance(b.id).actual.net })), []);
  return {
    at: Date.now(),
    system: { uptime: dur(process.uptime()), cpu: sys.cpu, ram: sys.memPct, emergency: Boolean(policy.emergency?.active), mode: policy.globalMode },
    connections: conn,
    running,
    waiting: { decisions: decisions.length, approvals: approvals.length, leadpilot: lpWaiting, top: decisions.slice(0, 3).map((d) => `${d.code} — ${d.title}`) },
    trading: acc ? { venue: cfg.mode === "mt5demo" ? "MT5 демо" : cfg.mode === "paper" ? "paper" : cfg.mode, equity: +Number(acc.equity || 0).toFixed(2), positions: (acc.positions || []).length, halted: Boolean(cfg.halted) } : null,
    schedules,
    search: { today: ws.today },
    businesses,
    problems,
  };
}

/** Plain text for Telegram / logs. */
export const LEVEL_ICON = { connected: "🟢", limited: "🟡", simulated: "🧪", error: "🔴", off: "⚪" };
export const LEVEL_BG = { connected: "свързано", limited: "ограничено", simulated: "симулация", error: "грешка", off: "изключено" };
export function statusText(s) {
  const c = s.connections.map((x) => `${LEVEL_ICON[x.level] || "⚪"} ${x.name}: ${x.detail}`).join("\n");
  return [
    `NEXORA · ${new Date(s.at).toLocaleString("bg-BG")}${s.system.emergency ? "\n🛑 EMERGENCY STOP е активен" : ""}`,
    `Работи от ${s.system.uptime} · CPU ${s.system.cpu}% · RAM ${s.system.ram}% · режим ${s.system.mode}`,
    `\nВРЪЗКИ\n${c}`,
    `\nСЕГА РАБОТИ (${s.running.length})\n${s.running.slice(0, 12).join("\n") || "нищо в момента"} \n${s.schedules} активни графика`,
    `\nЧАКА ТЕБ\n❓ решения: ${s.waiting.decisions} · ✋ одобрения: ${s.waiting.approvals} · ✉ LeadPilot: ${s.waiting.leadpilot}${s.waiting.top.length ? `\n${s.waiting.top.join("\n")}` : ""}`,
    s.trading ? `\nТРЕЙДИНГ\n${s.trading.venue} · equity ${s.trading.equity} · позиции ${s.trading.positions}${s.trading.halted ? " · СПРЯН" : ""}` : "",
    s.problems.length ? `\nПОСЛЕДНИ ПРОБЛЕМИ\n${s.problems.map((p) => `• ${new Date(p.at).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit" })} [${p.source}] ${p.text}`).join("\n")}` : "",
  ].filter(Boolean).join("\n");
}
