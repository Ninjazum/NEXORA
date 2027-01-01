import { createCore, createBackground } from "./core.js";
import { createVoice, sfx } from "./voice.js";
import { createNexoraVoice, cleanForSpeech } from "./nexora-voice.js";
import { createLocalVoice, createPiperPlayer } from "./voice-local.js";
import { emit as hubEmit, on as hubOn } from "./ui.js";
import { store as appStore, loadAll } from "./store.js";
import { overview } from "./views/overview.js";
import { tradingViews } from "./views/trading.js";
import { commerceViews } from "./views/commerce.js";
import { systemViews } from "./views/system.js";
import { mt5View } from "./views/mt5.js";
import { commerceOps } from "./views/commerce-ops.js";
import { commandViews } from "./views/command.js";
import { autopilotViews } from "./views/autopilot.js";
import { labViews } from "./views/lab.js";
import { commerceAutoViews } from "./views/commerce-auto.js";
import { adsViews } from "./views/ads.js";
import { home } from "./views/home.js";
import { voicePage } from "./views/voice.js";
import { discovery } from "./views/discovery.js";
import { watch } from "./views/watch.js";
import { portfolio } from "./views/portfolio.js";
import { launch } from "./views/launch.js";
import { creative } from "./views/creative.js";
import { commander } from "./views/commander.js";
import { validation } from "./views/validation.js";
import { aigateway } from "./views/aigateway.js";
import { decisions } from "./views/decisions.js";
import { modulesView } from "./views/modules.js";
import { factory } from "./views/factory.js";
import { memory } from "./views/memory.js";
import { research } from "./views/research.js";
import { business } from "./views/business.js";
import { prospects } from "./views/prospects.js";
import { leadpilot } from "./views/leadpilot.js";
import { saas } from "./views/saas.js";
import { automations as workflows } from "./views/automations.js";
import { mcpView } from "./views/mcp.js";
import { skills } from "./views/skills.js";
import { finintel } from "./views/finintel.js";
import { galaxy } from "./views/galaxy.js";
import { netguard } from "./views/netguard.js";
import { vision } from "./views/vision.js";
import { initShell, renderHelp, refreshAttention } from "./shell.js";
import { initFx, enter, countUp } from "./fx.js";
import { renderTabs, highlight } from "./nav.js";

// broken avatars disappear (no inline handlers: the Content-Security-Policy forbids them)
document.addEventListener("error", (e) => { if (e.target?.matches?.("img[data-hide-broken]")) e.target.style.visibility = "hidden"; }, true);

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const fmtEur = (n) => "€" + Math.round(n || 0).toLocaleString("bg-BG");
const fmtTime = (ts) => new Date(ts).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

const prefs = {
  tts: localStorage.getItem("nx.tts") !== "0",
  sfx: localStorage.getItem("nx.sfx") !== "0",
};

const store = {
  ai: null,
  discord: null,
  leads: [],
  stages: ["new", "contacted", "demo", "proposal", "won", "lost"],
  cpuHistory: [],
  ramHistory: [],
  busy: false,
  speaking: false,
  listening: false,
  errorUntil: 0,
};

// ═══ visuals ═══════════════════════════════════════════════
createBackground($("#bg-particles"));
const core = createCore($("#core"));

function updateCoreState() {
  let s = "idle";
  let label = "STANDBY";
  let hint = voice.supported ? "Натисни микрофона или Ctrl+Space и говори" : "Пиши команда в конзолата";
  if (Date.now() < store.errorUntil) { s = "error"; label = "FAULT"; hint = "Виж съобщението в конзолата"; }
  else if (store.listening) { s = "listening"; label = "LISTENING"; hint = "Слушам…"; }
  else if (store.speaking) { s = "speaking"; label = "SPEAKING"; hint = "Кликни ядрото, за да спра гласа"; }
  else if (store.busy) { s = "thinking"; label = "PROCESSING"; hint = "Анализирам…"; }
  core.setState(s);
  const el = $("#core-state");
  el.textContent = label;
  el.className = "core-state " + s;
  $("#core-hint").textContent = hint;
  $("#btn-stop").hidden = !store.busy;
  setPill("pill-voice", store.listening ? "ok" : voice.supported ? "" : "warn", store.listening ? "LIVE" : voice.supported ? "READY" : "N/A");
}

// ═══ boot sequence ═════════════════════════════════════════
const bootLines = [
  ["Initializing NEXORA kernel", "ok"],
  ["Loading holographic interface", "ok"],
  ["Calibrating neural core lattice", "ok"],
  ["Linking AI cognition module", null],
  ["Establishing Discord uplink", null],
  ["Mounting client pipeline", "ok"],
  ["Voice subsystem", null],
  ["All systems nominal", "ok"],
];
let helloReceived = false;
async function boot() {
  if (localStorage.getItem("nx.boot") === "0") {
    $("#boot").classList.add("done");
    $("#hud").classList.add("ready");
    return;
  }
  const log = $("#boot-log");
  const bar = $("#boot-progress");
  // decrypt-style title reveal
  const title = document.querySelector(".boot-title");
  if (title) {
    const word = "NEXORA", glyphs = "▚▞▙▟◆◇⌬⏣01";
    for (let f = 0; f <= 14; f++) {
      title.innerHTML = word.split("").map((ch, i) => (f / 14 > i / word.length + 0.08 ? ch : `<span class="glyph">${glyphs[(Math.random() * glyphs.length) | 0]}</span>`)).join("");
      await new Promise((r) => setTimeout(r, 45));
    }
    title.textContent = word;
  }
  for (let i = 0; i < bootLines.length; i++) {
    const [text] = bootLines[i];
    let status = bootLines[i][1];
    if (i === 3) status = store.ai?.enabled ? "ok" : "warn";
    if (i === 4) status = store.discord?.status === "online" ? "ok" : "warn";
    if (i === 6) status = voice.supported ? "ok" : "warn";
    const label = status === "ok" ? "[ OK ]" : status === "warn" ? "[WARN]" : "[ .. ]";
    log.innerHTML += `<div>&gt; ${text.padEnd(38, ".")} <span class="${status}">${label}</span></div>`;
    log.scrollTop = log.scrollHeight;
    bar.style.width = `${((i + 1) / bootLines.length) * 100}%`;
    await new Promise((r) => setTimeout(r, i === 2 && !helloReceived ? 420 : 210));
  }
  await new Promise((r) => setTimeout(r, 350));
  $("#boot").classList.add("done");
  $("#hud").classList.add("ready");
  sfx("boot", prefs.sfx);
  core.burst();
}

// ═══ websocket ═════════════════════════════════════════════
let ws;
let retry = 0;
function connect() {
  ws = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
  ws.onopen = () => { retry = 0; setPill("pill-core", "ok", "LINK"); $("#cell-live").className = "cell live on"; };
  ws.onclose = (e) => {
    if (e.code === 4401) { location.reload(); return; } // session expired
    setPill("pill-core", "err", "LOST");
    $("#cell-live").className = "cell live lost";
    setTimeout(connect, Math.min(8000, 800 * 2 ** retry++));
  };
  ws.onmessage = (e) => handle(JSON.parse(e.data));
}
function send(msg) {
  if (ws?.readyState === 1) ws.send(JSON.stringify(msg));
  else toast("Няма връзка със сървъра на NEXORA.", "error");
}

function handle(m) {
  switch (m.type) {
    case "hello":
      helloReceived = true;
      store.stages = m.stages;
      renderSystem(m.system);
      renderAi(m.ai);
      renderDiscord(m.discord);
      renderLeads(m.leads, m.pipeline);
      $("#activity").innerHTML = "";
      appStore.activity = [...m.activity];
      m.activity.forEach(addActivity);
      loadAll().catch((err) => toast(`Данните не се заредиха: ${err.message}`, "error"));
      renderStrip(m.strip);
      break;
    case "stats": renderSystem(m.system); break;
    case "ai.status": renderAi(m.status); break;
    case "discord.state": renderDiscord(m.state); break;
    case "discord.message": addDiscordMessage(m.message, true); break;
    case "leads": renderLeads(m.leads, m.pipeline); break;
    case "log":
      addActivity(m.entry);
      appStore.activity.push(m.entry);
      if (appStore.activity.length > 300) appStore.activity.shift();
      hubEmit("change:activity");
      break;
    case "trading": hubEmit("ws:trading", m.state); break;
    case "trading.config": hubEmit("ws:trading.config", m.config); break;
    case "strategies": hubEmit("ws:strategies", m.strategies); break;
    case "products": hubEmit("ws:products", m.products); break;
    case "commerce.changed": hubEmit("change:commerce", m.what); break;
    case "voice.studio": hubEmit("voice:studio", m.settings); break;
    case "agents.feed": hubEmit("agents.feed", m.msg); break;
    case "agents.state": hubEmit("change:network"); break;
    case "tasks.changed": renderStrip(m.strip); hubEmit("change:tasks"); break;
    case "brain.changed": hubEmit("change:brain", m.name); break;
    case "telegram.state": hubEmit("change:security"); break;
    case "strip": renderStrip(m.strip); break;
    case "autopilot": {
      const b = $("#appr-badge");
      if (b) { b.hidden = !m.pending; b.textContent = m.pending; }
      document.body.classList.toggle("emergency", Boolean(m.emergency));
      hubEmit("change:autopilot");
      break;
    }
    case "audit":
      renderStrip(m.strip);
      hubEmit("change:security");
      if (m.ev.level === "alert") toast(`🛡 ${m.ev.message}`, "error");
      break;
    case "commerce.event":
      hubEmit("ws:trading.event", m.event); // same notification feed
      if (m.event.kind === "order") {
        const b = $("#orders-badge");
        b.hidden = currentRoute === "orders";
        b.textContent = String((Number(b.textContent) || 0) + 1);
        sfx("win", prefs.sfx);
      } else sfx("recv", prefs.sfx);
      toast(m.event.title, m.event.kind === "order" ? "ok" : "info");
      break;
    case "trading.event":
      hubEmit("ws:trading.event", m.event);
      if (currentRoute !== "notifications") {
        const b = $("#notif-badge");
        b.hidden = false;
        b.textContent = appStore.unread;
      }
      if (m.event.kind === "win") { core.ping(); sfx("win", prefs.sfx); }
      else if (m.event.kind === "loss" || m.event.kind === "reject" || m.event.kind === "veto") sfx("error", prefs.sfx);
      else sfx("recv", prefs.sfx);
      toast(m.event.title, m.event.kind === "win" || m.event.kind === "open" ? "ok" : m.event.kind === "signal" ? "info" : "error");
      break;
    case "runner.changed": hubEmit("change:runner"); break;
    case "watch.changed": hubEmit("change:watch"); break;
    case "watch.alert": {
      const al = m.alert;
      hubEmit("change:watch");
      if (al.level !== "info") {
        const b = $("#nav-watch");
        if (b && currentRoute !== "watch") { b.hidden = false; b.textContent = String((Number(b.textContent) || 0) + 1); }
        toast(`🛰 ${al.title}`, al.level === "alert" ? "error" : "info");
        sfx(al.level === "alert" ? "error" : "recv", prefs.sfx);
      }
      if (m.speak) speakReply(al.spoken || al.title);
      break;
    }
    case "watch.brief":
      hubEmit("change:watch");
      if (m.speak) speakReply(m.brief.headline);
      break;
    case "toast": toast(m.message, m.level); break;
    case "hud.control": hudControl(m.control); break;
    case "ai.user": addMessage("user", m.text); break;
    case "ai.thinking": ensureAiMessage().showThinking(); break;
    case "ai.tool_start": ensureAiMessage().toolStart(m.name); sfx("tool", prefs.sfx); break;
    case "ai.tool": ensureAiMessage().toolStart(m.name); break;
    case "ai.tool_result": ensureAiMessage().toolEnd(m.name, m.ok); break;
    case "hud.vision": sessionStorage.setItem("nx.vision.q", m.question || ""); location.hash = "#/vision"; break;
    case "ai.delta": ensureAiMessage().append(m.text); break;
    case "ai.break": ensureAiMessage().append("\n\n"); break;
    case "ai.done": finishAi(m.stopped); break;
    case "ai.error":
      finishAi(true);
      addMessage("err", m.message);
      store.errorUntil = Date.now() + 2500;
      setTimeout(updateCoreState, 2600);
      updateCoreState();
      sfx("error", prefs.sfx);
      break;
    case "ai.reset":
      $("#transcript").innerHTML = '<div class="msg sys">Нов разговор. Паметта на сесията е изчистена.</div>';
      current = null;
      break;
  }
}

// ═══ pills ═════════════════════════════════════════════════
function setPill(id, cls, text) {
  const el = document.getElementById(id);
  el.className = "pill " + (cls || "");
  el.querySelector("b").textContent = text;
}

// ═══ system ════════════════════════════════════════════════
function setGauge(id, pct) {
  const g = document.getElementById(id);
  const C = 263.9;
  g.querySelector(".value").style.strokeDashoffset = C - (C * Math.min(100, pct)) / 100;
  g.querySelector("b").textContent = Math.round(pct);
  g.classList.toggle("hot", pct > 85);
}
function fmtUptime(sec) {
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  return d ? `${d}д ${h}ч ${m}м` : `${h}ч ${m}м`;
}
function renderSystem(s) {
  setGauge("g-cpu", s.cpu);
  setGauge("g-ram", s.memPct);
  $("#sys-host").textContent = s.hostname.toUpperCase();
  $("#sys-cpu-model").textContent = s.cpuModel;
  $("#sys-cpu-model").title = s.cpuModel;
  $("#sys-cores").textContent = s.cores;
  $("#sys-ram").textContent = `${(s.memUsed / 1e9).toFixed(1)} / ${(s.memTotal / 1e9).toFixed(1)} GB`;
  $("#sys-uptime").textContent = fmtUptime(s.uptime);
  store.cpuHistory.push(s.cpu);
  store.ramHistory.push(s.memPct);
  if (store.cpuHistory.length > 80) { store.cpuHistory.shift(); store.ramHistory.shift(); }
  drawSpark();
  updateTicker(s);
}
function drawSpark() {
  const c = $("#spark");
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = c.clientWidth, h = c.clientHeight;
  if (!w) return;
  c.width = w * dpr; c.height = h * dpr;
  const x = c.getContext("2d");
  x.setTransform(dpr, 0, 0, dpr, 0, 0);
  x.strokeStyle = "rgba(34,211,238,0.08)";
  for (let i = 1; i < 4; i++) { x.beginPath(); x.moveTo(0, (h / 4) * i); x.lineTo(w, (h / 4) * i); x.stroke(); }
  const line = (data, color, fill) => {
    if (data.length < 2) return;
    const step = w / 79;
    const off = w - (data.length - 1) * step;
    x.beginPath();
    data.forEach((v, i) => { const px = off + i * step, py = h - (v / 100) * (h - 4) - 2; i ? x.lineTo(px, py) : x.moveTo(px, py); });
    x.strokeStyle = color; x.lineWidth = 1.5; x.shadowColor = color; x.shadowBlur = 6; x.stroke(); x.shadowBlur = 0;
    if (fill) {
      x.lineTo(w, h); x.lineTo(off, h); x.closePath();
      const g = x.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, fill); g.addColorStop(1, "rgba(0,0,0,0)");
      x.fillStyle = g; x.fill();
    }
  };
  line(store.ramHistory, "#8b5cf6");
  line(store.cpuHistory, "#22d3ee", "rgba(34,211,238,0.22)");
  x.font = '10px "JetBrains Mono"';
  x.fillStyle = "#22d3ee"; x.fillText("CPU", 4, 11);
  x.fillStyle = "#8b5cf6"; x.fillText("RAM", 34, 11);
}

let tickerSig = "";
function updateTicker(s) {
  const p = store.pipeline || { total: 0, openValue: 0 };
  const d = store.discord;
  const items = [
    `<b>NEXORA</b> Intelligence. Automated.`,
    `<b>CPU</b> ${Math.round(s.cpu / 5) * 5}%`,
    `<b>RAM</b> ${Math.round(s.memPct)}%`,
    `<b>AI</b> ${store.ai?.enabled ? store.ai.model : "OFFLINE"}`,
    `<b>DISCORD</b> ${d?.guild?.name ?? d?.status ?? "—"}`,
    `<b>PIPELINE</b> ${p.total} клиента · ${fmtEur(p.openValue)} отворени`,
    `<b>DIVISIONS</b> AI · FLOW · VOICE · LABS`,
    `<b>NODE</b> ${s.node}`,
  ];
  const sig = items.join("|");
  if (sig === tickerSig) return;
  tickerSig = sig;
  $("#ticker").innerHTML = items.map((i) => `<span>${i}</span>`).join("");
}

// ═══ AI status ═════════════════════════════════════════════
function renderAi(a) {
  store.ai = a;
  appStore.ai = a;
  hubEmit("change:ai");
  const gem = a.provider === "gemini";
  setPill("pill-ai", a.enabled ? (a.busy ? "busy" : gem ? "warn" : "ok") : "err", a.enabled ? (a.busy ? "BUSY" : gem ? "GEMINI" : "ONLINE") : "NO KEY");
  const pill = document.getElementById("pill-ai");
  if (pill) pill.title = a.providers?.anthropicDown ? `Claude: ${a.providers.anthropicDown.reason} — работи Gemini` : gem ? "Работи Gemini (резервен доставчик)" : "Claude";
  $("#core-model").textContent = a.enabled ? a.model : "offline";
  $("#core-effort").textContent = gem ? "gemini" : a.effort;
  $("#core-turns").textContent = a.turns;
  $("#core-cost").textContent = a.usage.estCostUsd.toFixed(4);
  $("#sys-tokens").textContent = `${(a.usage.input + a.usage.output).toLocaleString("bg-BG")}`;
  store.busy = a.busy;
  setModule("ai", a.enabled);
  updateCoreState();
}
function setModule(name, on) {
  document.querySelector(`.module[data-mod="${name}"]`)?.classList.toggle("active", Boolean(on));
}

// ═══ Discord ═══════════════════════════════════════════════
const seenDiscord = new Set();
function renderDiscord(d) {
  store.discord = d;
  appStore.discord = d;
  hubEmit("change:discord");
  const labels = { online: "ONLINE", connecting: "SYNC…", error: "ERROR", not_configured: "NO TOKEN" };
  const cls = { online: "ok", connecting: "busy", error: "err", not_configured: "warn" }[d.status];
  setPill("pill-discord", cls, labels[d.status] ?? d.status);
  $("#dc-status").textContent = d.botTag ?? labels[d.status] ?? "";
  setModule("flow", d.status === "online");

  const icon = $("#dc-icon");
  if (d.guild) {
    $("#dc-name").textContent = d.guild.name;
    $("#dc-sub").textContent = `${d.channels.length} канала · бот ${d.botTag ?? ""}`;
    $("#dc-members").textContent = d.guild.memberCount ?? "—";
    $("#dc-online").textContent = d.guild.onlineCount ?? "—";
    if (d.guild.icon) { icon.style.backgroundImage = `url(${d.guild.icon})`; icon.textContent = ""; }
    else { icon.style.backgroundImage = ""; icon.textContent = d.guild.name.slice(0, 1).toUpperCase(); }
  } else {
    $("#dc-name").textContent = d.status === "not_configured" ? "Discord не е свързан" : d.botTag ?? "Без сървър";
    $("#dc-sub").textContent = d.status === "not_configured" ? "Добави DISCORD_BOT_TOKEN в .env" : d.error ?? "Покани бота в сървъра си";
    $("#dc-members").textContent = "—";
    $("#dc-online").textContent = "—";
  }
  const warn = d.error || d.warning;
  $("#dc-warning").hidden = !warn;
  $("#dc-warning").textContent = warn ?? "";
  const invite = $("#dc-invite");
  invite.hidden = !d.inviteUrl || (d.guild && !d.warning);
  if (d.inviteUrl) invite.href = d.inviteUrl;

  const sel = $("#dc-channel");
  const prev = sel.value;
  sel.innerHTML = d.channels.length ? d.channels.map((c) => `<option value="${c.id}">#${esc(c.name)}</option>`).join("") : "<option value=''>—</option>";
  sel.value = d.channels.some((c) => c.id === prev) ? prev : d.defaultChannelId ?? "";
  $("#dc-send button").disabled = d.status !== "online" || !d.channels.length;

  (d.feed || []).forEach((m) => addDiscordMessage(m, false));
}
function addDiscordMessage(m, live) {
  if (seenDiscord.has(m.id)) return;
  seenDiscord.add(m.id);
  const feed = $("#dc-feed");
  feed.querySelector(".empty")?.remove();
  const el = document.createElement("div");
  el.className = "dc-msg";
  el.innerHTML = `<img src="${esc(m.avatar)}" alt="" loading="lazy" data-hide-broken />
    <div><div class="h"><b>${esc(m.author)}</b>${m.bot ? '<span class="bot">BOT</span>' : ""} · <span class="ch">#${esc(m.channel)}</span> · ${fmtTime(m.ts)}</div>
    <div class="c">${esc(m.content).slice(0, 600)}</div></div>`;
  feed.appendChild(el);
  while (feed.children.length > 60) feed.firstChild.remove();
  feed.scrollTop = feed.scrollHeight;
  if (live) { core.ping(); flashPanel("discord", "scan"); }
}
$("#dc-send").addEventListener("submit", (e) => {
  e.preventDefault();
  const input = $("#dc-text");
  const content = input.value.trim();
  if (!content) return;
  send({ type: "discord.send", channel: $("#dc-channel").value, content });
  input.value = "";
  sfx("send", prefs.sfx);
});

// ═══ CRM ═══════════════════════════════════════════════════
const STAGE_BG = { new: "нов", contacted: "контакт", demo: "демо", proposal: "оферта", won: "спечелен", lost: "загубен" };
function renderLeads(leads, pipeline) {
  const prevWon = store.pipeline?.byStage?.won ?? null;
  store.leads = leads;
  store.pipeline = pipeline;
  $("#crm-total").textContent = `${pipeline.total} LEADS`;
  $("#crm-open").textContent = fmtEur(pipeline.openValue);
  $("#crm-won").textContent = fmtEur(pipeline.wonValue);
  const closed = (pipeline.byStage.won || 0) + (pipeline.byStage.lost || 0);
  $("#crm-rate").textContent = closed ? `${Math.round((pipeline.byStage.won / closed) * 100)}%` : "—";
  const max = Math.max(1, ...Object.values(pipeline.byStage));
  $("#crm-stages").innerHTML = store.stages
    .map((s) => `<div class="stage" data-s="${s}"><span>${STAGE_BG[s]}</span><div class="bar"><i style="width:${(pipeline.byStage[s] / max) * 100}%"></i></div><b>${pipeline.byStage[s]}</b></div>`)
    .join("");
  const list = $("#crm-leads");
  if (!leads.length) {
    list.innerHTML = '<div class="empty">Няма клиенти още. Добави първия — или кажи на NEXORA.</div>';
  } else {
    list.innerHTML = [...leads]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map(
        (l) => `<div class="lead" data-id="${l.id}" data-stage="${l.stage}">
          <div class="name" title="${esc(l.company)}">${esc(l.company)}</div><div class="val">${fmtEur(l.value)}</div>
          <div class="meta">${esc([l.industry, l.service, l.contact].filter(Boolean).join(" · ") || "—")}</div>
          <div class="ctrl"><select class="stage-select">${store.stages.map((s) => `<option value="${s}" ${s === l.stage ? "selected" : ""}>${STAGE_BG[s]}</option>`).join("")}</select>
          <button class="del" title="Изтрий">✕</button></div></div>`,
      )
      .join("");
  }
  if (prevWon !== null && pipeline.byStage.won > prevWon) { core.burst(); sfx("win", prefs.sfx); flashPanel("crm", "focus"); }
}
$("#crm-leads").addEventListener("change", (e) => {
  if (!e.target.matches(".stage-select")) return;
  send({ type: "lead.update", id: e.target.closest(".lead").dataset.id, patch: { stage: e.target.value } });
});
$("#crm-leads").addEventListener("click", (e) => {
  if (!e.target.matches(".del")) return;
  const lead = e.target.closest(".lead");
  if (confirm(`Да изтрия ли „${lead.querySelector(".name").textContent}“?`)) send({ type: "lead.delete", id: lead.dataset.id });
});
$("#lead-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const f = new FormData(e.target);
  send({ type: "lead.add", lead: Object.fromEntries(f.entries()) });
  e.target.reset();
  sfx("send", prefs.sfx);
});

// ═══ activity ══════════════════════════════════════════════
function addActivity(entry) {
  const list = $("#activity");
  const li = document.createElement("li");
  li.className = entry.level;
  li.innerHTML = `<time>${fmtTime(entry.ts)}</time><span class="src">${esc(entry.source)}</span><span class="t" title="${esc(entry.message)}">${esc(entry.message)}</span>`;
  list.prepend(li);
  while (list.children.length > 80) list.lastChild.remove();
}

// ═══ console / chat ════════════════════════════════════════
function renderMarkdown(src) {
  const blocks = [];
  let s = esc(src).replace(/```(\w*)\n?([\s\S]*?)(```|$)/g, (_, lang, code) => {
    blocks.push(`<pre><code>${code.replace(/\n$/, "")}</code></pre>`);
    return `\u0000${blocks.length - 1}\u0000`;
  });
  s = s
    .replace(/`([^`\n]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*\n]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  const out = [];
  let list = null;
  for (const line of s.split("\n")) {
    const ul = line.match(/^\s*[-•*]\s+(.*)/);
    const ol = line.match(/^\s*\d+[.)]\s+(.*)/);
    const hd = line.match(/^#{1,4}\s+(.*)/);
    if (ul || ol) {
      const tag = ul ? "ul" : "ol";
      if (list !== tag) { if (list) out.push(`</${list}>`); out.push(`<${tag}>`); list = tag; }
      out.push(`<li>${(ul || ol)[1]}</li>`);
      continue;
    }
    if (list) { out.push(`</${list}>`); list = null; }
    if (hd) out.push(`<h4>${hd[1]}</h4>`);
    else if (line.trim()) out.push(`<p>${line}</p>`);
  }
  if (list) out.push(`</${list}>`);
  return out.join("").replace(/<p>\u0000(\d+)\u0000<\/p>|\u0000(\d+)\u0000/g, (_, a, b) => blocks[a ?? b]);
}

function addMessage(kind, text) {
  const el = document.createElement("div");
  el.className = `msg ${kind}`;
  if (kind === "user") el.textContent = text;
  else el.innerHTML = kind === "ai" ? `<div class="body">${renderMarkdown(text)}</div>` : esc(text);
  $("#transcript").appendChild(el);
  scrollTranscript();
  $("#suggestions").hidden = true;
  return el;
}
function scrollTranscript() {
  const t = $("#transcript");
  t.scrollTop = t.scrollHeight;
}

let current = null;
function ensureAiMessage() {
  if (current) return current;
  const el = document.createElement("div");
  el.className = "msg ai streaming";
  el.innerHTML = `<div class="tools"></div><div class="body"></div>`;
  $("#transcript").appendChild(el);
  const body = el.querySelector(".body");
  const tools = el.querySelector(".tools");
  let text = "";
  let raf = 0;
  const paint = () => { raf = 0; body.innerHTML = renderMarkdown(text); scrollTranscript(); };
  current = {
    el,
    get text() { return text; },
    showThinking() {
      if (!text && !body.querySelector(".thinking-dots")) body.innerHTML = '<span class="thinking-dots"><i></i><i></i><i></i></span>';
    },
    append(d) { text += d; if (!raf) raf = requestAnimationFrame(paint); },
    toolStart(name) {
      if (tools.querySelector(`[data-n="${name}"].run`)) return;
      const chip = document.createElement("span");
      chip.className = "tool run";
      chip.dataset.n = name;
      chip.textContent = name;
      tools.appendChild(chip);
      this.showThinking();
      scrollTranscript();
    },
    toolEnd(name, ok) {
      const chip = tools.querySelector(`[data-n="${name}"].run`);
      if (chip) chip.className = `tool ${ok ? "ok" : "fail"}`;
    },
    finish() {
      if (raf) cancelAnimationFrame(raf);
      text = text.trim();
      body.innerHTML = text ? renderMarkdown(text) : '<em style="color:var(--muted)">— прекъснато —</em>';
      el.classList.remove("streaming");
      scrollTranscript();
    },
  };
  return current;
}
function finishAi(silent) {
  if (!current) return;
  const msg = current;
  current = null;
  msg.finish();
  if (!silent && msg.text) {
    sfx("recv", prefs.sfx);
    if (prefs.tts) speakReply(msg.text);
  } else if (!msg.text) {
    msg.el.remove();
  }
}

function submit(text) {
  text = text.trim();
  if (!text) return;
  if (store.busy) return toast("NEXORA още обработва предишната команда.", "error");
  stopSpeaking();
  send({ type: "chat", text });
  sfx("send", prefs.sfx);
}
const input = $("#input");
$("#composer").addEventListener("submit", (e) => {
  e.preventDefault();
  submit(input.value);
  input.value = "";
  autosize();
});
input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); $("#composer").requestSubmit(); }
});
function autosize() { input.style.height = "auto"; input.style.height = Math.min(140, input.scrollHeight) + "px"; }
input.addEventListener("input", autosize);
$("#suggestions").addEventListener("click", (e) => { if (e.target.tagName === "BUTTON") submit(e.target.textContent); });
$("#btn-stop").addEventListener("click", () => send({ type: "stop" }));
$("#btn-reset").addEventListener("click", () => send({ type: "reset" }));

function syncChips() {
  $("#btn-tts").classList.toggle("on", prefs.tts);
  $("#btn-sfx").classList.toggle("on", prefs.sfx);
}
$("#btn-tts").addEventListener("click", () => { prefs.tts = !prefs.tts; localStorage.setItem("nx.tts", prefs.tts ? "1" : "0"); if (!prefs.tts) stopSpeaking(); syncChips(); });
$("#btn-sfx").addEventListener("click", () => { prefs.sfx = !prefs.sfx; localStorage.setItem("nx.sfx", prefs.sfx ? "1" : "0"); syncChips(); });
syncChips();

// ═══ voice ═════════════════════════════════════════════════
const voice = createVoice({
  lang: "bg-BG",
  onInterim: (t) => { input.value = t; autosize(); },
  onFinal: (t) => { input.value = ""; autosize(); submit(t); },
  onState: (s, err) => {
    store.listening = s === "listening";
    $("#mic").classList.toggle("on", store.listening);
    if (s === "listening") sfx("listen", prefs.sfx);
    if (s === "error") toast(err === "not-allowed" ? "Разреши достъп до микрофона в браузъра." : `Гласово разпознаване: ${err}`, "error");
    updateCoreState();
  },
  onLevel: (v) => core.setLevel(v),
  onSpeak: (on) => { store.speaking = on; updateCoreState(); localVoice.speaking(on); },
});
// Voice Studio (local AI and voice): settings + what is installed; refreshed when they change
let studio = { tts: "auto", stt: "auto", wakeWord: false, wakePhrase: "nexora", bargeIn: true, mute: false, chunkChars: 170, vad: {} };
let localVoiceInfo = { stt: { ready: false }, piper: { ready: false }, privacy: "free-only" };
async function loadStudio() {
  const r = await fetch("/api/voice/local?light=1").then((x) => (x.ok ? x.json() : null)).catch(() => null);
  if (!r) return;
  studio = r.settings;
  localVoiceInfo = r;
  applyWake();
}
const localVoice = createLocalVoice({
  getSettings: () => studio,
  isSpeaking: () => store.speaking,
  stopSpeaking: () => stopSpeaking(),
  onCommand: (t) => { input.value = ""; autosize(); submit(t); },
  onInterim: (t) => { if (!input.value) input.placeholder = t; },
  onState: (s) => {
    store.listening = ["listening", "hearing", "wake"].includes(s);
    $("#mic").classList.toggle("on", store.listening);
    if (s === "listening" || s === "wake") sfx("listen", prefs.sfx);
    if (s === "nothing") toast("Не чух нищо.", "info");
    updateCoreState();
  },
  onLevel: (v) => core.setLevel(v),
  onError: (err) => toast(`Локално разпознаване: ${err.message}`, "error"),
});
const piper = createPiperPlayer({ onSpeak: (on) => { store.speaking = on; updateCoreState(); localVoice.speaking(on); } });
function applyWake() {
  const can = studio.wakeWord && !studio.mute && localVoiceInfo.stt?.ready;
  if (can !== localVoice.wake) localVoice.setWake(can).catch((err) => toast(`Микрофон: ${err.message}`, "error"));
  setPill("pill-voice", can ? "ok" : nexoraVoice.ready ? "ok" : voice.supported ? "" : "warn", can ? "WAKE" : nexoraVoice.ready ? "NEXORA" : "READY");
}
hubOn("voice:studio", (s) => { studio = s; if (s.mute) stopSpeaking(); loadStudio(); });
// Nexora voice (ElevenLabs through NEXORA); the browser voice is the fallback
let fallbackWarned = false;
const nexoraVoice = createNexoraVoice({
  onSpeak: (on) => { store.speaking = on; updateCoreState(); localVoice.speaking(on); },
  onLevel: (v) => core.setLevel(v),
  onFallback: (err) => { if (!fallbackWarned) { fallbackWarned = true; toast(`Гласът на Nexora: ${err.message} — ползвам гласа на браузъра.`, "info"); } },
});
nexoraVoice.refreshStatus().then(() => setPill("pill-voice", nexoraVoice.ready ? "ok" : voice.supported ? "" : "warn", nexoraVoice.ready ? "NEXORA" : voice.supported ? "READY" : "N/A"));
hubOn("voice:changed", () => nexoraVoice.refreshStatus());
/** Speak a reply with the engine the Voice Studio picked; muted → silent; strict-offline → only local engines. */
async function speakReply(text) {
  if (studio.mute) return;
  const offline = localVoiceInfo.privacy === "strict-offline";
  const n = studio.chunkChars || 170;
  const engines = studio.tts === "auto" ? ["elevenlabs", "piper", "browser"] : [studio.tts];
  for (const e of engines) {
    if (e === "elevenlabs" && !offline && (await nexoraVoice.speak(text, { chunkChars: n }).catch(() => false))) return;
    if (e === "piper" && localVoiceInfo.piper?.ready && (await piper.speak(cleanForSpeech(text), n))) return;
    if (e === "browser" && voice.ttsSupported && voice.speak(text, { localOnly: offline, chunkChars: n }) !== false) return;
  }
  if (offline) toast("Строго офлайн: няма локален глас (Piper или гласове на Windows).", "info");
}
function stopSpeaking() { nexoraVoice.cancel(); voice.cancelSpeak(); piper.cancel(); }
loadStudio();
window.__nexoraVoice = nexoraVoice; // the Voice page uses the same player (one audio context)
if (!voice.supported) {
  $("#mic").classList.add("unsupported");
  $("#mic").title = "Гласовото разпознаване работи в Chrome и Edge";
}
/** The mic: local Whisper when installed (nothing leaves the computer); else the browser's recognition (cloud). */
function listen() {
  if (store.listening) {
    voice.stop();
    localVoice.cancel();
    return;
  }
  if (studio.stt !== "browser" && localVoiceInfo.stt?.ready) return localVoice.listenOnce().catch((err) => toast(`Микрофон: ${err.message}`, "error"));
  if (studio.stt === "local") return toast(`Локалното разпознаване не е налично: ${localVoiceInfo.stt?.why || "?"} (Nexora › Глас).`, "error");
  if (localVoiceInfo.privacy === "strict-offline") return toast("Строго офлайн: разпознаването на браузъра праща звука в облака. Инсталирай локален Whisper (Nexora › Глас).", "error");
  if (!voice.supported) return toast("Гласовото разпознаване работи в Chrome и Edge.", "error");
  voice.toggle();
}
$("#mic").addEventListener("click", listen);
$("#core").addEventListener("click", () => {
  if (store.speaking) stopSpeaking();
  else listen();
  core.ping();
});
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && e.code === "Space") { e.preventDefault(); if (currentRoute !== "assistant") location.hash = "#/assistant"; $("#mic").click(); }
  // Ctrl+Shift+S: Screen Vision (the browser still asks which window to share)
  if (e.ctrlKey && e.shiftKey && e.code === "KeyS") { e.preventDefault(); location.hash = "#/vision"; setTimeout(() => document.getElementById("vi-cap")?.click(), 200); }
  if (e.key === "Escape") { stopSpeaking(); voice.stop(); localVoice.cancel(); if (store.busy) send({ type: "stop" }); }
  if (e.key === "/" && currentRoute === "assistant" && !["TEXTAREA", "INPUT", "SELECT"].includes(document.activeElement.tagName)) { e.preventDefault(); input.focus(); }
});

// ═══ HUD control (driven by the AI) ════════════════════════
function flashPanel(name, effect) {
  const el = document.querySelector(`[data-panel="${name}"]`);
  if (!el) return;
  if (effect === "scan") {
    const bar = document.createElement("div");
    bar.className = "scanbar";
    el.appendChild(bar);
    setTimeout(() => bar.remove(), 2900);
  } else {
    el.classList.add("focus");
    el.scrollIntoView({ behavior: "smooth", block: "nearest" });
    setTimeout(() => el.classList.remove("focus"), 2600);
  }
}
const PANEL_ROUTE = { crm: "clients", trading: "risk", commerce: "research" };
function hudControl({ panel, effect }) {
  if (panel) {
    const route = PANEL_ROUTE[panel] || "assistant";
    if (route !== currentRoute) location.hash = `#/${route}`;
    if (PANEL_ROUTE[panel]) panel = null;
  }
  if (effect === "alert") {
    const f = $("#alert-flash");
    f.classList.remove("on"); void f.offsetWidth; f.classList.add("on");
    sfx("error", prefs.sfx);
  } else if (effect === "celebrate") {
    core.burst();
    sfx("win", prefs.sfx);
  }
  if (panel) flashPanel(panel, effect === "scan" ? "scan" : "focus");
}

// ═══ toasts & clock ════════════════════════════════════════
function toast(message, level = "info") {
  const el = document.createElement("div");
  el.className = `toast ${level}`;
  el.textContent = message;
  el.style.setProperty("--t", "4.2s");
  $("#toasts").appendChild(el);
  setTimeout(() => { el.classList.add("out"); setTimeout(() => el.remove(), 380); }, 4200);
}
function tick() {
  const now = new Date();
  $("#clock-time").textContent = now.toTimeString().slice(0, 8);
  $("#clock-date").textContent = now.toLocaleDateString("bg-BG", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
}
setInterval(tick, 1000);
tick();

// ═══ router ════════════════════════════════════════════════
const VIEWS = { home, voice: voicePage, discovery, watch, portfolio, launch, creative, commander, validation, aigateway, decisions, modules: modulesView, factory, memory, research, business, prospects, leadpilot, saas, workflows, mcp: mcpView, skills, finintel, galaxy, netguard, vision, overview, ...tradingViews, mt5: mt5View, ...commerceViews, ...commerceOps, ...systemViews, ...commandViews, ...autopilotViews, ...labViews, ...commerceAutoViews, ...adsViews };
const mounted = new Set();
let currentRoute = null;

function showRoute() {
  const route = (location.hash.replace(/^#\/?/, "") || "home").split("?")[0];
  const el = document.querySelector(`.view[data-view="${route}"]`);
  if (!el) { location.hash = "#/home"; return; }
  currentRoute = route;
  document.querySelectorAll(".view").forEach((v) => v.classList.toggle("active", v === el));
  highlight(route);
  renderHelp(route);
  document.getElementById("views").scrollTop = 0;
  enter(el);
  setTimeout(() => countUp(el), 60);
  if (route === "watch") { const b = $("#nav-watch"); if (b) { b.hidden = true; b.textContent = "0"; } }
  if (route === "orders") { const b = $("#orders-badge"); if (b) { b.hidden = true; b.textContent = "0"; } }
  renderView(route);
  if (route === "assistant") setTimeout(scrollTranscript, 50);
}

function renderView(route) {
  const view = VIEWS[route];
  if (!view) return;
  const el = document.querySelector(`.view[data-view="${route}"]`);
  const needsTrading = ["overview", "market", "bots", "backtest", "risk", "journal", "mt5", "automations", "integrations", "finance"].includes(route);
  if (needsTrading && !appStore.trading) return; // mounts once data arrives
  try {
    if (!mounted.has(route)) { view.mount(el); mounted.add(route); }
    view.refresh?.(el);
  } catch (err) {
    console.error(err);
    toast(`Грешка в изгледа ${route}: ${err.message}`, "error");
  }
}

const VIEW_DEPS = {
  "change:trading": ["overview", "bots", "risk", "journal", "mt5", "automations", "integrations"],
  "change:tasks": ["tasks", "overview"],
  "change:autopilot": ["autopilot", "approvals", "launch", "commander"],
  "change:runner": ["runner", "scanner", "lab", "discovery", "portfolio"],
  "change:watch": ["watch", "home"],
  "change:network": ["network"],
  "change:brain": ["brain", "memory"],
  "change:security": ["security"],
  "change:products": ["overview", "research", "marketing", "suppliers", "stores", "pipeline", "pricing"],
  "change:commerce": ["skills", "finintel", "decisions", "commander", "factory", "memory", "research", "business", "prospects", "leadpilot", "saas", "workflows", "mcp", "launch", "stores", "orders", "competitors", "commerce-analytics", "fulfillment", "support", "returns", "pricing", "ads", "ads-ab"],
  "change:activity": ["overview", "notifications"],
  "change:events": ["notifications"],
  "change:ai": ["overview", "automations", "integrations", "billing", "settings"],
  "change:discord": ["automations", "integrations"],
};
let pending = new Set();
for (const [ev, routes] of Object.entries(VIEW_DEPS)) {
  hubOn(ev, () => {
    if (ev === "change:trading" && appStore.trading) {
      const c = appStore.trading.config;
      const m5 = appStore.trading.mt5;
      const mt5Mode = c.mode === "mt5demo";
      setPill("pill-trading", c.halted ? "err" : mt5Mode && !m5?.ready ? "warn" : "ok", c.halted ? "HALTED" : mt5Mode ? "MT5 DEMO" : c.mode === "paper" ? "PAPER" : "SIGNALS");
      $("#side-mode-title").textContent = mt5Mode ? "MT5 DEMO" : c.mode === "paper" ? "PAPER MODE" : "SIGNALS MODE";
      $("#side-mode").textContent = c.halted ? "търговията е спряна" : mt5Mode ? (m5?.ready ? `демо #${m5.account.login}` : "MT5 не е готов") : c.mode === "paper" ? "симулирана търговия" : "само известия";
      const nav = $("#nav-mt5");
      if (nav) {
        nav.textContent = m5?.ready ? "ON" : m5?.connected ? "!" : "OFF";
        nav.style.color = m5?.ready ? "var(--ok)" : m5?.connected ? "var(--warn)" : "";
      }
      setModule("trading", !c.halted);
    }
    if (ev === "change:products") setModule("commerce", appStore.products.length > 0);
    if (routes.includes(currentRoute)) {
      pending.add(currentRoute);
      requestAnimationFrame(() => { for (const r of pending) if (r === currentRoute) renderView(r); pending.clear(); });
    }
  });
}

hubOn("assistant:ask", (text) => {
  location.hash = "#/assistant";
  setTimeout(() => submit(text), 60);
});
// ═══ status strip & broadcast (ЕФИР) mode ═══════════════════
function renderStrip(s) {
  if (!s) return;
  const t = $("#cell-tasks b");
  t.textContent = `${s.tasks.done} / ${s.tasks.total}`;
  $("#cell-tasks").classList.toggle("warn", s.tasks.total > s.tasks.done);
  $("#cell-data b").textContent = s.data.stores ? (s.data.ok ? `ОК · ${s.data.stores} магазина` : "ГРЕШКА В СИНХРОНА") : "ЛОКАЛНИ";
  $("#cell-data").classList.toggle("bad", !s.data.ok);
  $("#cell-agents b").textContent = `${s.agents} АГЕНТА · ${s.ai ? "ОНЛАЙН" : "ЛОКАЛНО"}`;
  const b = $("#sec-badge");
  if (b) {
    b.hidden = !s.security.alerts;
    b.textContent = s.security.alerts;
  }
}
function setBroadcast(on) {
  document.body.classList.toggle("broadcast", on);
  localStorage.setItem("nx.broadcast", on ? "1" : "0");
  $("#cell-broadcast b").textContent = on ? "ЕФИР · СКРИТО" : "ЕФИР · ВИДИМО";
  $("#cell-broadcast").classList.toggle("on", on);
}
$("#cell-broadcast").addEventListener("click", () => setBroadcast(!document.body.classList.contains("broadcast")));
document.addEventListener("keydown", (e) => {
  if (e.ctrlKey && (e.key === "b" || e.key === "B")) {
    e.preventDefault();
    setBroadcast(!document.body.classList.contains("broadcast"));
  }
});
setBroadcast(localStorage.getItem("nx.broadcast") === "1");
initFx();
renderTabs();
initShell();
{
  // where the dashboard is opened from (local or the public URL)
  const local = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(location.host);
  const cl = document.querySelector("#cell-link b");
  if (cl) cl.textContent = local ? "ЛОКАЛНА · 127.0.0.1" : `ОТДАЛЕЧЕНА · ${location.hostname}`;
}
let attT;
for (const ev of ["change:autopilot", "change:commerce", "change:tasks", "change:runner", "change:security"]) hubOn(ev, () => { clearTimeout(attT); attT = setTimeout(refreshAttention, 1500); });
addEventListener("hashchange", showRoute);
let resizeT;
addEventListener("resize", () => { clearTimeout(resizeT); resizeT = setTimeout(() => currentRoute && renderView(currentRoute), 150); });

updateCoreState();
showRoute();
connect();
boot();
