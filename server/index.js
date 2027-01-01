import "./core/instance-lock.js"; // must be first: one NEXORA per data folder
import "./core/net.js"; // the network monitor / offline guard wraps every outgoing connection before anything connects
import http from "node:http";
import express from "express";
import { WebSocketServer } from "ws";
import { config, PUBLIC_DIR, aiEnabled } from "./config.js";
import { installLocale } from "./core/ui-locale.js";
import { indexHtml } from "./core/page.js";
import { bus, log, recentActivity } from "./bus.js";
import { systemStats } from "./system.js";
import { listLeads, addLead, updateLead, deleteLead, pipelineSummary, LEAD_STAGES } from "./store.js";
import { startDiscord, getDiscordState, setAskHandler, sendDiscordMessage, notify } from "./discord-bot.js";
import { askFromHud, askFromDiscord, aiStatus, resetConversation, stopGeneration } from "./ai.js";
import { mountApi, hostGuard, overviewData } from "./api.js";
import { stripState } from "./agents-api.js";
import { authMiddleware, cookieToken, validSession } from "./core/auth.js";
import { initAutopilot } from "./autopilot.js";
import { securityHeaders, wsAllowed } from "./core/remote.js";
import { remoteSetupToken, isSetUp } from "./core/auth.js";
import { bootRuntime, installShutdown, runtimeStatus, initRuntimeSchedules } from "./core/runtime.js";
import { enqueue, getJob } from "./core/queue.js";
import { notifyOwner } from "./agents.js";
import { discoverGeminiModels } from "./ai-gemini.js";

const app = express();
app.set("trust proxy", config.remote.trustProxy);
app.disable("x-powered-by");
app.use(securityHeaders);
app.use(hostGuard);
app.use(authMiddleware); // every /api route needs a session, except the self-authenticating ones (webhook, MT5 EA)
// the page itself: in strict-offline the web fonts from Google are left out (system fonts instead) and the page is
// told it is offline, so the browser loads nothing from the internet either
installLocale(app, indexHtml);
app.use(express.static(PUBLIC_DIR));

function snapshot() {
  return {
    system: systemStats(),
    ai: aiStatus(),
    discord: getDiscordState(),
    leads: listLeads(),
    stages: LEAD_STAGES,
    pipeline: pipelineSummary(),
    activity: recentActivity(),
    overview: overviewData(),
    strip: stripState(),
  };
}

app.get("/api/state", (_req, res) => res.json(snapshot()));
// public: minimal (uptime monitors, Docker HEALTHCHECK); details need a session
app.get("/api/health", (_req, res) => res.json({ ok: true }));
app.get("/api/system/runtime", (_req, res) => res.json({ ...runtimeStatus(), ai: aiEnabled(), discord: getDiscordState().status }));
app.get("/api/status/live", async (_req, res) => res.json(await (await import("./status/live.js")).liveStatus()));
app.post("/api/system/backup", (_req, res) => res.json({ jobId: enqueue("system.backup", { label: "manual" }, { source: "ръчно", maxAttempts: 1 }) }));
app.get("/api/system/jobs/:id", (req, res) => res.json(getJob(req.params.id)));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: "/ws" });
mountApi(app, broadcast);

function broadcast(msg) {
  const data = JSON.stringify(msg);
  for (const ws of wss.clients) if (ws.readyState === 1) ws.send(data);
}

wss.on("connection", (ws, req) => {
  // Only this machine, or the public URL over HTTPS with the matching Origin (remote mode).
  if (!wsAllowed(req)) {
    ws.close(1008, "origin not allowed");
    return;
  }
  if (!validSession(cookieToken(req.headers.cookie))) {
    ws.close(4401, "login required");
    return;
  }
  ws.send(JSON.stringify({ type: "hello", ...snapshot() }));

  ws.on("message", async (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    const reply = (m) => ws.readyState === 1 && ws.send(JSON.stringify(m));
    try {
      switch (msg.type) {
        case "chat": {
          const text = String(msg.text || "").trim().slice(0, 8000);
          if (!text) return;
          broadcast({ type: "ai.user", text });
          log("ai", "you", text.slice(0, 100));
          await askFromHud(text, broadcast);
          break;
        }
        case "stop":
          stopGeneration();
          break;
        case "reset":
          resetConversation();
          broadcast({ type: "ai.reset" });
          break;
        case "discord.send": {
          const r = await sendDiscordMessage(msg.channel, String(msg.content || "").slice(0, 2000));
          reply({ type: "toast", level: "ok", message: `Изпратено в #${r.channel}` });
          break;
        }
        case "lead.add": {
          if (!msg.lead?.company) throw new Error("Въведи име на фирма.");
          const lead = addLead({ ...msg.lead, source: "hud" });
          log("ok", "crm", `Нов клиент: ${lead.company}`);
          notify(`Нов клиент: ${lead.company}`, `${lead.service || "—"} · €${lead.value}`);
          break;
        }
        case "lead.update": {
          const lead = updateLead(msg.id, msg.patch || {});
          if (lead && msg.patch?.stage) {
            log("ok", "crm", `${lead.company} → ${lead.stage}`);
            if (lead.stage === "won") notify(`Спечелен клиент: ${lead.company}`, `€${lead.value} · ${lead.service || ""}`);
          }
          break;
        }
        case "lead.delete":
          deleteLead(msg.id);
          break;
      }
    } catch (err) {
      reply({ type: "toast", level: "error", message: err.message });
    }
  });
});

// Fan-out from modules to every open dashboard
bus.on("log", (entry) => broadcast({ type: "log", entry }));
bus.on("discord.state", (state) => broadcast({ type: "discord.state", state }));
bus.on("discord.message", (message) => broadcast({ type: "discord.message", message }));
bus.on("leads", (leads) => broadcast({ type: "leads", leads, pipeline: pipelineSummary() }));
bus.on("ai.status", (status) => broadcast({ type: "ai.status", status }));
bus.on("hud.control", (control) => broadcast({ type: "hud.control", control }));
bus.on("request.status", (cb) => cb(snapshot()));

setInterval(() => broadcast({ type: "stats", system: systemStats() }), 1500);

setAskHandler(askFromDiscord);

server.listen(config.port, config.host, () => {
  const url = `http://localhost:${server.address().port}`; // PORT=0 → the OS picks a free port (tests)
  config.listenPort = server.address().port; // the real port, for links NEXORA writes (quotes, bookings) when there is no public address
  console.log(`
  ███╗   ██╗███████╗██╗  ██╗ ██████╗ ██████╗  █████╗
  ████╗  ██║██╔════╝╚██╗██╔╝██╔═══██╗██╔══██╗██╔══██╗
  ██╔██╗ ██║█████╗   ╚███╔╝ ██║   ██║██████╔╝███████║
  ██║╚██╗██║██╔══╝   ██╔██╗ ██║   ██║██╔══██╗██╔══██║
  ██║ ╚████║███████╗██╔╝ ██╗╚██████╔╝██║  ██║██║  ██║
  ╚═╝  ╚═══╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═╝  ╚═╝╚═╝  ╚═╝
        Intelligence. Automated.   →  ${url}
`);
  log("ok", "core", `Command center online на ${url}`);
  {
    const gem = String(process.env.GEMINI_API_KEY || "").trim().length > 10;
    const claude = Boolean(config.ai.apiKey) || Boolean(process.env.ANTHROPIC_AUTH_TOKEN);
    log(aiEnabled() ? "ok" : "warn", "ai", aiEnabled() ? `AI ядро: ${claude ? `${config.ai.model} · effort ${config.ai.effort}` : "Gemini"}${claude && gem ? " · резервен: Gemini" : ""}` : "AI ядрото е офлайн — липсва ANTHROPIC_API_KEY или GEMINI_API_KEY.");
  }
  startDiscord();
  // the Discord bot keeps one live-status message up to date (every minute; DISCORD_LIVE_STATUS=false turns it off)
  if (process.env.DISCORD_LIVE_STATUS !== "false") {
    const tick = async () => {
      if (getDiscordState().status !== "online") return;
      const { liveStatus } = await import("./status/live.js");
      const { upsertLiveStatus } = await import("./discord-bot.js");
      await upsertLiveStatus(await liveStatus());
    };
    setTimeout(() => tick().catch(() => {}), 20_000).unref();
    setInterval(() => tick().catch(() => {}), Number(process.env.NEXORA_LIVE_STATUS_SEC || 60) * 1000).unref();
  }
  initRuntimeSchedules();
  initAutopilot();
  bootRuntime({ notifyOwner });
  if (config.remote.enabled) {
    log("ok", "core", `Отдалечен режим: ${config.remote.publicUrl} (HTTPS + 2FA задължителни)${config.remote.allowIps.length ? ` · IP филтър: ${config.remote.allowIps.join(", ")}` : ""}`);
    if (!isSetUp()) {
      const t = remoteSetupToken(config.remote.setupToken);
      console.log(`
  ПЪРВОНАЧАЛНА НАСТРОЙКА · setup токен: ${t}
  Отвори ${config.remote.publicUrl} и го въведи заедно с новата парола.
`);
    }
  }
});
installShutdown(server, wss);

server.on("error", (err) => {
  if (err.code === "EADDRINUSE") console.error(`Порт ${config.port} е зает. Смени PORT в .env.`);
  else console.error(err);
  process.exit(1);
});

// AI Gateway: learn which Gemini models this key can use (free; refreshed every 12 h)
const discover = () => discoverGeminiModels().then((m) => m.length && log("info", "ai", `Gemini: ${m.length} достъпни модела`)).catch((e) => log("warn", "ai", `Gemini модели: ${e.message}`));
setTimeout(discover, 3000).unref();
setInterval(discover, 12 * 3600e3).unref();
