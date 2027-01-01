import { $, $$, esc, fmt, api, toast, placeholder } from "../ui.js";
import { store } from "../store.js";

export const AGENTS = [
  { name: "NEXORA Assistant", role: "Чат и глас с инструменти: Discord, CRM, trading, commerce, HUD" },
  { name: "Signal Reviewer", role: "Второ мнение за TradingView сигнали — може само да наложи вето" },
  { name: "Market Analyst", role: "Технически анализ със сценарии и нива" },
  { name: "Product Analyst", role: "Оценка на търсене, конкуренция и рекламен потенциал" },
  { name: "Copywriter", role: "Продуктови текстове, hooks и видео сценарии" },
  { name: "Discord Agent", role: "Отговаря на /nexora и @NEXORA в сървъра" },
];

/** Real automations running in NEXORA and whether each is on right now. */
export function automationList() {
  const t = store.trading;
  const discordOn = store.discord?.status === "online";
  const aiOn = Boolean(store.ai?.enabled);
  const cfg = t?.config || {};
  const lastTv = t?.signals?.find((s) => s.source === "tradingview");
  return [
    { id: "pipeline", name: "TradingView → Risk → Paper → Journal", desc: lastTv ? `последен сигнал ${fmt.dt(lastTv.ts)}` : "очаква първия webhook", on: !cfg.halted },
    { id: "aiReview", name: "AI преглед на сигналите", desc: aiOn ? "AI може да наложи вето преди риск проверките" : "нужен е ANTHROPIC_API_KEY", on: Boolean(cfg.aiReview && aiOn), toggle: "aiReview" },
    { id: "stops", name: "Автоматични SL / TP", desc: "затваря paper позиции при достигане на нивата", on: !cfg.halted },
    { id: "daily", name: "Дневен reset на лимитите", desc: "нов дневен старт в полунощ (локално време)", on: true },
    { id: "discordAlerts", name: "Discord известия за сделки", desc: discordOn ? "отворени, затворени, отхвърлени сигнали, AI вето" : "Discord ботът не е свързан", on: discordOn },
    { id: "discordCmds", name: "Discord команди", desc: "/nexora · /status · /lead · /pipeline · @NEXORA", on: discordOn },
    { id: "leadAlerts", name: "CRM → Discord", desc: "нов или спечелен клиент → известие", on: discordOn },
  ];
}

const automations = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Automations</h1><p>Работещите автоматизации в NEXORA. Основната верига за трейдинг е по-долу — всеки сигнал минава през всички стъпки.</p></div></div>
      <section class="panel"><header class="panel-head"><span class="idx">FLOW</span><h2>АВТОМАТИЗИРАН ТРЕЙДИНГ</h2></header><div class="flow" id="au-flow"></div>
        <p class="note">AI не може да заобиколи риск ограниченията — може само да отхвърли сигнал. Изпълнението е симулирано (paper), докато MT5 мостът не бъде добавен и тестван на демо акаунт.</p></section>
      <div class="grid g2" style="margin-top:14px">
        <section class="panel"><header class="panel-head"><span class="idx">ON</span><h2>АКТИВНИ АВТОМАТИЗАЦИИ</h2></header><div class="list" id="au-list"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">AI</span><h2>AI АГЕНТИ</h2></header><div class="list" id="au-agents"></div></section>
      </div>
      <section class="panel phase" style="margin-top:14px"><span class="phase-badge">PHASE 6</span><h3 style="margin:0;font-family:var(--f-hud);letter-spacing:.14em;color:var(--white)">AUTOMATION BUILDER · TASK SCHEDULER</h3>
        <ul><li>Визуален builder: тригер (webhook, график, събитие) → условия → действия</li><li>Периодични задачи: дневно резюме на дневника, седмичен отчет за продуктите, проверка на цени</li><li>Telegram известия като втори канал</li></ul></section>`;
    $("#au-list", el).addEventListener("change", async (e) => {
      if (!e.target.dataset.toggle) return;
      await api("/trading/config", { method: "PUT", body: { [e.target.dataset.toggle]: e.target.checked } }).catch((err) => toast(err.message, "error"));
    });
  },
  refresh(el) {
    const cfg = store.trading?.config || {};
    const aiOn = Boolean(store.ai?.enabled);
    const node = (name, sub, on) => `<div class="node ${on ? "on" : "off"}"><b>${name}</b><span>${sub}</span></div>`;
    const arrow = `<div class="arrow"></div>`;
    $("#au-flow", el).innerHTML = [
      node("TRADINGVIEW", "alert → webhook", true),
      node("WEBHOOK", "secret · rate limit", true),
      node("AI REVIEW", cfg.aiReview && aiOn ? "вето при нужда" : "изключен", cfg.aiReview && aiOn),
      node("RISK ENGINE", cfg.halted ? "СПРЯН" : "лимити · размер", !cfg.halted),
      node(cfg.mode === "signals" ? "ALERT" : cfg.mode === "mt5demo" ? "MT5 DEMO" : "PAPER", cfg.mode === "signals" ? "само известие" : cfg.mode === "mt5demo" ? (store.trading?.mt5?.ready ? "EA изпълнява" : "EA не е готов") : "симулирано", !cfg.halted && (cfg.mode !== "mt5demo" || store.trading?.mt5?.ready)),
      node("JOURNAL", "статистика", true),
      node("DISCORD", store.discord?.status === "online" ? "известие" : "офлайн", store.discord?.status === "online"),
    ].join(arrow);
    $("#au-list", el).innerHTML = automationList()
      .map((a) => `<div class="item"><div class="head"><b>${esc(a.name)}</b>${a.toggle ? `<label class="switch"><input type="checkbox" data-toggle="${a.toggle}" ${cfg[a.toggle] ? "checked" : ""}/><i></i></label>` : `<span class="tag ${a.on ? "ok" : "warn"}">${a.on ? "активна" : "неактивна"}</span>`}</div><div class="sub">${esc(a.desc)}</div></div>`)
      .join("");
    $("#au-agents", el).innerHTML = AGENTS.map((g) => `<div class="item"><div class="head"><b>${esc(g.name)}</b><span class="tag ${aiOn ? "ok" : "warn"}">${aiOn ? "онлайн" : "офлайн"}</span></div><div class="sub">${esc(g.role)}</div></div>`).join("");
  },
};

const integrations = {
  mount(el) {
    el.innerHTML = `<div class="page-head"><div><h1>Integrations</h1><p>Външните връзки на NEXORA и какво трябва за всяка.</p></div></div><div class="grid g3" id="in-grid"></div>`;
  },
  refresh(el) {
    const ai = store.ai, d = store.discord, t = store.trading;
    const lastTv = t?.signals?.find((s) => s.source === "tradingview");
    const card = (name, state, cls, body) => `<section class="panel"><header class="panel-head"><h2>${name}</h2><span class="tag ${cls}">${state}</span></header><div class="note">${body}</div></section>`;
    $("#in-grid", el).innerHTML = [
      card("CLAUDE AI", ai?.enabled ? "свързан" : "няма ключ", ai?.enabled ? "ok" : "warn", ai?.enabled ? `Модел <b>${esc(ai.model)}</b> · effort ${esc(ai.effort)}` : "Добави <code>ANTHROPIC_API_KEY</code> в .env и рестартирай."),
      card("DISCORD", d?.status === "online" ? "онлайн" : d?.status || "—", d?.status === "online" ? "ok" : "warn", d?.guild ? `Сървър <b>${esc(d.guild.name)}</b> · бот ${esc(d.botTag)}` : d?.inviteUrl ? `<a href="${esc(d.inviteUrl)}" target="_blank" rel="noopener" style="color:var(--cyan)">Покани бота в сървъра →</a>` : "Добави <code>DISCORD_BOT_TOKEN</code> в .env."),
      card("TRADINGVIEW", lastTv ? "получава" : "готов", lastTv ? "ok" : "test", lastTv ? `Последен сигнал ${fmt.dt(lastTv.ts)} · ${esc(lastTv.symbol)}` : 'Webhook е активен. Настройка в <a href="#/risk" style="color:var(--cyan)">Risk Manager</a>.'),
      card("BINANCE MARKET DATA", "публичен", "ok", "Исторически крипто свещи за бектест и анализ — без ключ."),
      card("METATRADER 5", t?.mt5?.ready ? "свързан" : t?.mt5?.connected ? "блокиран" : "offline", t?.mt5?.ready ? "ok" : "warn", t?.mt5?.account ? `#${t.mt5.account.login} · ${esc(t.mt5.account.server)} · ${esc(t.mt5.account.tradeMode)}${t.mt5.blocked ? ` · ${esc(t.mt5.blocked)}` : ""}` : 'EA мост, само демо. Настройка в <a href="#/mt5" style="color:var(--cyan)">MT5 Bridge</a>.'),
      card("SHOPIFY", "активно", "ok", 'Магазини, продукти, поръчки, tracking. Свързване в <a href="#/stores" style="color:var(--cyan)">My Stores</a>.'),
      card("CJ DROPSHIPPING", "активно", "ok", 'Търсене на доставчици, доставка, поръчки към доставчик. Настройка в <a href="#/suppliers" style="color:var(--cyan)">Suppliers</a>.'),
      card("TELEGRAM", "Phase 6", "research", "Втори канал за известия за сигнали и сделки."),
      card("SUPABASE · AUTH", "Phase 7", "research", "Акаунти, workspaces и облачна база, когато NEXORA стане онлайн SaaS."),
      card("STRIPE", "Phase 7", "research", "Абонаменти и плащания."),
    ].join("");
  },
};

const notifications = {
  mount(el) {
    el.innerHTML = `<div class="page-head"><div><h1>Notifications</h1><p>Събития от трейдинга (откриване, затваряне, отказ, AI вето) и пълният лог на активността. Същите събития отиват и в Discord.</p></div></div>
      <div class="grid g2"><section class="panel"><header class="panel-head"><span class="idx">EV</span><h2>TRADING СЪБИТИЯ</h2></header><div class="list" id="nt-ev"></div></section>
      <section class="panel"><header class="panel-head"><span class="idx">LOG</span><h2>АКТИВНОСТ</h2></header><ol class="activity" id="nt-log" style="max-height:70vh"></ol></section></div>`;
  },
  refresh(el) {
    store.unread = 0;
    const badge = document.getElementById("notif-badge");
    if (badge) { badge.hidden = true; badge.textContent = "0"; }
    const icon = { open: "▶", win: "✓", loss: "✕", reject: "⛔", veto: "◉", signal: "◆" };
    $("#nt-ev", el).innerHTML = store.events.length
      ? store.events.map((e) => `<div class="item"><div class="head"><b>${icon[e.kind] || "•"} ${esc(e.title)}</b><span class="note">${fmt.dt(e.ts)}</span></div><div class="sub">${esc(e.text).replace(/\n/g, "<br>")}</div></div>`).join("")
      : `<div class="note">Няма събития в тази сесия.</div>`;
    $("#nt-log", el).innerHTML = store.activity
      .slice()
      .reverse()
      .map((e) => `<li class="${e.level}"><time>${fmt.time(e.ts)}</time><span class="src">${esc(e.source)}</span><span class="t" title="${esc(e.message)}">${esc(e.message)}</span></li>`)
      .join("");
  },
};

const billing = {
  mount(el) {
    el.innerHTML = placeholder({ phase: "PHASE 7", title: "Billing", intro: "Абонаменти и плащания за SaaS версията на NEXORA.", items: ["Stripe абонаменти: Starter / Pro / Business", "Лимити по план: ботове, продукти, AI заявки", "Фактури и история на плащанията"], need: "Stripe акаунт и онлайн хостинг на платформата." }) +
      `<section class="panel" style="max-width:820px;margin-top:14px"><header class="panel-head"><span class="idx">AI</span><h2>AI USAGE MANAGER</h2></header><div class="kpis" id="bl-ai" style="margin:0"></div><p class="note">Приблизително по цените на Claude Opus 5.5 ($4 / $20 за милион токена). Брояч за текущата сесия на сървъра. По-нисък <code>NEXORA_EFFORT</code> в .env = по-евтини и по-бързи отговори.</p></section>`;
  },
  refresh(el) {
    const u = store.ai?.usage;
    if (!u) return;
    $("#bl-ai", el).innerHTML = `
      <div class="kpi"><span>Заявки</span><b>${u.requests}</b></div>
      <div class="kpi"><span>Input токени</span><b>${fmt.num(u.input, 0)}</b><small>от кеш ${fmt.num(u.cacheRead, 0)}</small></div>
      <div class="kpi"><span>Output токени</span><b>${fmt.num(u.output, 0)}</b></div>
      <div class="kpi"><span>Разход ≈</span><b>$${u.estCostUsd.toFixed(4)}</b></div>`;
  },
};

const ROADMAP = [
  ["Phase 1", "Архитектура, дизайн, dashboard", "done", "Локален single-user; акаунтите идват с облака във Phase 7"],
  ["Phase 2", "TradingView, MT5, Journal, Risk Manager", "done", "TradingView ✓ · Risk ✓ · Journal ✓ · MT5 мост (само демо) ✓"],
  ["Phase 3", "Strategy Builder, Backtesting, Paper Trading", "done", ""],
  ["Phase 4", "Product Research, Profit Calculator", "done", "+ AI оценка и AI Marketing"],
  ["Phase 5", "Shopify, доставчици, конкуренти", "done", "Shopify ✓ · CJ Dropshipping ✓ · Competitors + трендове ✓ · Orders ✓ · Profit analytics ✓ · Support AI ✓"],
  ["Phase 6", "AI агенти и автоматизации", "partial", "6 AI агента ✓ · Automation builder и scheduler — предстоят"],
  ["Phase 7", "Абонаменти, сигурност, пускане", "todo", ""],
  ["Phase 8", "Други бизнес сектори", "todo", ""],
];

const settings = {
  mount(el) {
    el.innerHTML = `<div class="page-head"><div><h1>Settings</h1><p>Настройки на интерфейса и пътна карта на проекта. Ключовете и модела се задават в <code>.env</code>.</p></div></div>
      <div class="grid g2">
        <section class="panel"><header class="panel-head"><span class="idx">UI</span><h2>ИНТЕРФЕЙС</h2></header>
          <div class="list">
            <label class="switch"><input type="checkbox" id="st-tts" /><i></i>Гласов отговор (text-to-speech)</label>
            <label class="switch"><input type="checkbox" id="st-sfx" /><i></i>Звукови ефекти</label>
            <label class="switch"><input type="checkbox" id="st-boot" /><i></i>Boot анимация при старт</label>
          </div>
          <div class="lbl" style="margin-top:14px">AI ЯДРО</div><dl class="kv" id="st-ai"></dl>
          <div class="lbl" style="margin-top:14px">ДАННИ</div>
          <p class="note">Всичко се пази локално в папка <code>data/</code>: <code>trading-account.json</code>, <code>trading-config.json</code>, <code>strategies.json</code>, <code>products.json</code>, <code>leads.json</code>. Направи копие на папката за backup.</p>
        </section>
        <section class="panel"><header class="panel-head"><span class="idx">MAP</span><h2>ROADMAP</h2></header><div class="list" id="st-road"></div></section>
      </div>`;
    const bind = (id, btn) => {
      const box = $(id, el);
      box.checked = document.getElementById(btn).classList.contains("on");
      box.addEventListener("change", () => document.getElementById(btn).click());
    };
    bind("#st-tts", "btn-tts");
    bind("#st-sfx", "btn-sfx");
    $("#st-boot", el).checked = localStorage.getItem("nx.boot") !== "0";
    $("#st-boot", el).addEventListener("change", (e) => localStorage.setItem("nx.boot", e.target.checked ? "1" : "0"));
    $("#st-road", el).innerHTML = ROADMAP.map(([p, title, st, note]) => `<div class="item"><div class="head"><b>${p} · ${esc(title)}</b><span class="tag ${st === "done" ? "ok" : st === "partial" ? "test" : "research"}">${st === "done" ? "готово" : st === "partial" ? "частично" : "предстои"}</span></div>${note ? `<div class="sub">${esc(note)}</div>` : ""}</div>`).join("");
  },
  refresh(el) {
    const ai = store.ai;
    $("#st-ai", el).innerHTML = `<div><dt>СТАТУС</dt><dd>${ai?.enabled ? "онлайн" : "офлайн"}</dd></div><div><dt>МОДЕЛ</dt><dd>${esc(ai?.model || "—")}</dd></div><div><dt>EFFORT</dt><dd>${esc(ai?.effort || "—")}</dd></div><div><dt>СМЯНА</dt><dd>NEXORA_MODEL / NEXORA_EFFORT в .env</dd></div>`;
  },
};

export const systemViews = { automations, integrations, notifications, billing, settings };
