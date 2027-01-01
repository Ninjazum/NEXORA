// "Днес" — the home screen: one glance at what needs you and how every business is doing.
import { $, esc, fmt, api, emit, on } from "../ui.js";

const MODE = { manual: "MANUAL", assisted: "ASSISTED", autonomous: "AUTONOMOUS", off: "ИЗКЛ." };
const ENG = { trading: "Трейдинг", commerce: "Магазин", fulfillment: "Изпълнение", marketing: "Реклама", intelligence: "Разузнаване", support: "Поддръжка" };

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Късна нощ, шефе." : h < 12 ? "Добро утро, шефе." : h < 18 ? "Добър ден, шефе." : "Добър вечер, шефе.";
}
function spark(values) {
  if (!values || values.length < 2) return "";
  const min = Math.min(...values), max = Math.max(...values), w = 220, h = 46;
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - ((v - min) / (max - min || 1)) * (h - 4) - 2).toFixed(1)}`).join(" ");
  const up = values.at(-1) >= values[0];
  return `<svg class="spark-svg" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${pts}" class="${up ? "up" : "down"}"/></svg>`;
}
const meter = (v, max) => `<div class="hmeter"><i style="width:${Math.min(100, max ? (v / max) * 100 : 0)}%" class="${max && v / max >= 1 ? "full" : max && v / max >= 0.8 ? "high" : ""}"></i></div>`;

export const home = {
  mount(el) {
    el.innerHTML = `
      <section class="home-hero">
        <div class="reactor" aria-hidden="true"><i></i><i></i><i></i><b></b></div>
        <div class="home-hero-text">
          <div class="home-date" id="hm-date"></div>
          <h1 id="hm-greet">${greeting()}</h1>
          <p id="hm-summary">Зареждам…</p>
          <form id="hm-ask" class="home-ask"><span>◈</span><input placeholder="Попитай Nexora… (напр. „как върви денят?“, „намери продукт за тест“)" autocomplete="off" /><button class="btn primary">ПИТАЙ</button></form>
        </div>
      </section>
      <div class="home-grid">
        <section class="panel home-attn"><header class="panel-head"><span class="idx">!</span><h2>НУЖНО Е ВНИМАНИЕ</h2><span class="note" id="hm-att-n"></span></header><div id="hm-att"></div></section>
        <section class="panel home-ap"><header class="panel-head"><span class="idx">AP</span><h2>AUTOPILOT</h2><a class="chip" href="#/autopilot">КОНТРОЛ →</a></header><div id="hm-ap"></div></section>
      </div>
      <div class="home-cards" id="hm-cards"></div>
      <div class="home-quick">
        <a href="#/assistant"><span>◈</span>Говори с Nexora</a>
        <a href="#/pipeline"><span>⇉</span>Продукти</a>
        <a href="#/runner"><span>▶</span>Стратегии на живо</a>
        <a href="#/support"><span>✉</span>Запитвания</a>
        <a href="#/ads"><span>✺</span>Реклами</a>
        <a href="#/approvals"><span>✋</span>Одобрения</a>
      </div>`;
    $("#hm-ask", el).addEventListener("submit", (e) => {
      e.preventDefault();
      const i = $("input", e.target);
      if (i.value.trim()) emit("assistant:ask", i.value.trim());
      i.value = "";
    });
    on("home:data", (d) => {
      if (el.isConnected && el.classList.contains("active")) this.render(el, d);
    });
  },
  async refresh(el) {
    this.render(el, await api("/home"));
  },
  render(el, d) {
    $("#hm-greet", el).textContent = greeting();
    $("#hm-date", el).textContent = new Date().toLocaleDateString("bg-BG", { weekday: "long", day: "numeric", month: "long" });
    const urgent = d.attention.filter((a) => a.level !== "info").length;
    $("#hm-summary", el).innerHTML = d.autopilot.emergency
      ? `<b class="neg">EMERGENCY STOP е активен.</b> Всичко автоматично е спряно.`
      : urgent
        ? `<b>${urgent}</b> ${urgent === 1 ? "нещо иска" : "неща искат"} твоето внимание${d.autopilot.pending ? `, от тях <b>${d.autopilot.pending}</b> чакат одобрение` : ""}.`
        : `Всичко е под контрол. Autopilot работи в режим <b>${MODE[d.autopilot.globalMode]}</b>.`;
    $("#hm-att-n", el).textContent = d.attention.length ? `${d.attention.length}` : "";
    $("#hm-att", el).innerHTML = d.attention.length
      ? d.attention.map((a) => `<a class="att ${a.level}" href="${a.href}"><i></i><span><small>${esc(a.area)}</small>${esc(a.text)}</span><em>→</em></a>`).join("")
      : `<div class="home-ok"><b>✓</b><span>Няма нищо спешно. Спокоен ден.</span></div>`;
    const ap = d.autopilot;
    $("#hm-ap", el).innerHTML = `
      <div class="ap-big ${ap.emergency ? "neg" : ""}">${ap.emergency ? "STOP" : MODE[ap.globalMode]}</div>
      <div class="eng-chips">${Object.entries(ap.engines).map(([k, v]) => `<span class="eng ${v}">${ENG[k] || k}<b>${MODE[v] || v}</b></span>`).join("")}</div>
      ${ap.pending ? `<a class="btn small primary" href="#/approvals" style="margin-top:10px">✋ ${ap.pending} ЧАКАТ ОДОБРЕНИЕ</a>` : ""}`;
    const t = d.trading, s = d.shop, o = d.orders, a = d.ads, ai = d.ai;
    const ret = t.startingBalance ? ((t.equity - t.startingBalance) / t.startingBalance) * 100 : 0;
    const money = (n, c) => fmt.money(n, c || "EUR");
    const pipe = s.pipeline, ptotal = Object.values(pipe).reduce((x, y) => x + y, 0) || 1;
    $("#hm-cards", el).innerHTML = `
      <a class="hcard" href="#/journal">
        <div class="hcard-top"><span class="hcard-ico">⌁</span><span>Трейдинг</span><em class="tag ${t.halted ? "err" : "ok"}">${t.halted ? "СПРЯН" : t.mode === "mt5demo" ? "MT5 DEMO" : t.mode.toUpperCase()}</em></div>
        <div class="hcard-big" data-private>${money(t.equity, t.currency)}</div>
        <div class="hcard-sub"><span class="${fmt.cls(t.todayPnl)}" data-private>${fmt.signed(t.todayPnl)} днес</span> · <span class="${fmt.cls(ret)}">${fmt.signed(ret, 1)}% общо</span></div>
        ${spark(t.equityHistory)}
        <div class="hcard-foot">${t.open} отворени · ${t.runners} стратегии на живо · MT5 ${t.mt5 === "ready" ? "✓" : t.mt5 === "blocked" ? "!" : "—"}</div>
      </a>
      <a class="hcard" href="#/commerce-analytics">
        <div class="hcard-top"><span class="hcard-ico">⌂</span><span>Магазин</span><em class="tag">${s.ordersToday} поръчки днес</em></div>
        <div class="hcard-big" data-private>${money(s.revenueToday, s.currency)}</div>
        <div class="hcard-sub">оборот днес · печалба 30 дни <b class="${fmt.cls(s.profit30)}" data-private>${money(s.profit30, s.currency)}</b></div>
        <div class="pipe-bar">${["research", "candidate", "listed", "testing", "winner"].map((k) => `<i class="${k}" style="flex:${pipe[k] || 0.0001}" title="${k}: ${pipe[k]}"></i>`).join("")}</div>
        <div class="hcard-foot">${pipe.research} проучване · ${pipe.candidate} кандидати · ${pipe.testing} в тест · <b>${pipe.winner} winners</b></div>
      </a>
      <a class="hcard" href="#/orders">
        <div class="hcard-top"><span class="hcard-ico">▣</span><span>Поръчки и клиенти</span></div>
        <div class="hcard-trio"><div><b class="${o.waiting ? "warnc" : ""}">${o.waiting}</b><span>чакат изпращане</span></div><div><b class="${o.overdue ? "neg" : ""}">${o.tickets}</b><span>запитвания${o.overdue ? ` (${o.overdue} просрочени)` : ""}</span></div><div><b>${o.returns}</b><span>връщания</span></div></div>
      </a>
      <a class="hcard" href="#/ads">
        <div class="hcard-top"><span class="hcard-ico">✺</span><span>Реклама</span><em class="tag ${a.level === "stop" ? "err" : a.level === "warn" || a.level === "nocap" ? "warn" : ""}">${a.connected ? `${a.connected} акаунта` : "не е свързана"}</em></div>
        <div class="hcard-big" data-private>${money(a.spendToday)}</div>
        <div class="hcard-sub">разход днес${a.capDay ? ` от лимит ${money(a.capDay)}` : " · няма лимит"}</div>
        ${a.capDay ? meter(a.spendToday, a.capDay) : ""}
      </a>
      <a class="hcard" href="#/assistant">
        <div class="hcard-top"><span class="hcard-ico">◈</span><span>Nexora</span><em class="tag ${ai.enabled ? "ok" : "warn"}">${ai.enabled ? "ОНЛАЙН" : "ОФЛАЙН"}</em></div>
        <div class="hcard-big">${ai.tasks.done} / ${ai.tasks.total}</div>
        <div class="hcard-sub">задачи днес · AI разход $${ai.spendToday} от $${ai.budgetDay}</div>
        ${meter(ai.spendToday, ai.budgetDay)}
      </a>`;
  },
};
