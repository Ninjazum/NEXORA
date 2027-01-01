// "Днес" — the home screen: the whole business as a live transit map.
// Four working lines run left to right. Where a line meets "Ти решаваш" the drawing shows the real Autopilot policy:
// a stop (waits for approval), a straight pass (autonomous) or a cut line (manual / off).
import { $, esc, fmt, api, emit, on, lineChart } from "../ui.js";
import { fx } from "../fx.js";

const MODE = { manual: "Ръчен", assisted: "С одобрение", autonomous: "Автономен", off: "Изключен" };
const RANK = { off: -1, manual: 0, assisted: 1, autonomous: 2 };
const ENG = [["trading", "Трейдинг", 3], ["commerce", "Магазин", 4], ["fulfillment", "Изпълнение", 5], ["marketing", "Реклама", 6], ["intelligence", "Разузнаване", 2], ["support", "Поддръжка", 5]];

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Късна нощ, шефе." : h < 12 ? "Добро утро, шефе." : h < 18 ? "Добър ден, шефе." : "Добър вечер, шефе.";
}

/** What an engine may really do: its own mode, capped by the global one. */
const effective = (ap, engine) => {
  const own = ap.engines[engine] ?? "off";
  if (ap.emergency) return "off";
  return RANK[own] <= RANK[ap.globalMode] ? own : ap.globalMode;
};

/** The four lines with their stations, built only from /api/home numbers. */
function lines(d) {
  const { trading: t, shop: s, orders: o, ads: a, autopilot: ap } = d;
  const st = (label, value, href, cls = "") => ({ label, value, href, cls });
  return [
    { n: 3, name: "Трейдинг", mode: t.halted ? "off" : effective(ap, "trading"), stations: [st("пазари", "", "market"), st("стратегии", t.runners, "runner"), st("риск", fmt.money(t.openRisk, t.currency), "risk"), st("позиции", t.open, "journal")], end: st("резултат днес", fmt.money(t.todayPnl, t.currency), "journal", fmt.cls(t.todayPnl)) },
    { n: 4, name: "Магазин", mode: effective(ap, "commerce"), stations: [st("проучване", s.pipeline.research, "pipeline"), st("кандидати", s.pipeline.candidate, "pipeline"), st("качени", s.pipeline.listed, "stores"), st("в тест", s.pipeline.testing, "pipeline")], end: st("печалба 30 дни", fmt.money(s.profit30, s.currency), "commerce-analytics", fmt.cls(s.profit30)) },
    { n: 5, name: "Поръчки", mode: effective(ap, "fulfillment"), stations: [st("нови днес", s.ordersToday, "orders"), st("за изпращане", o.waiting, "orders"), st("запитвания", o.tickets, "support"), st("връщания", o.returns, "returns")], end: st("оборот днес", fmt.money(s.revenueToday, s.currency), "orders") },
    { n: 6, name: "Реклама", mode: effective(ap, "marketing"), stations: [st("акаунти", a.connected, "ads-accounts"), st("криейтиви", "", "ads-creatives"), st("кампании", "", "ads"), st("лимит на ден", a.capDay ? fmt.money(a.capDay) : "няма", "autopilot")], end: st("разход днес", fmt.money(a.spendToday), "ads") },
  ];
}

const MODE_NOTE = { autonomous: "минава само", assisted: "с одобрение", manual: "само ръчно", off: "спряно" };

/** Wide screens: one SVG drawn at the width it has, so text keeps its size. */
function wideMap(list, pending, W) {
  const H = 404, gx = Math.round(W * 0.755), rows = [52, 152, 252, 352], x0 = 152;
  // the tracks leave their rows and run close together through the interchange
  const gateY = rows.map((_, i) => 124 + i * 52);
  const xs = [0, 1, 2, 3].map((i) => x0 + ((gx - 186 - x0) * i) / 3);
  const body = list.map((l, i) => {
    const y = rows[i], g = gateY[i], dy = Math.abs(g - y), a = gx - 46 - dy, b = gx + 46 + dy, endX = W - 62;
    const inPath = `M${x0 - 36} ${y}H${a}L${gx - 46} ${g}H${gx}`, outPath = `M${gx} ${g}H${gx + 46}L${b} ${y}H${endX}`;
    const open = l.mode === "autonomous" || l.mode === "assisted";
    const station = (s, x, cls = "") => `<a href="#/${s.href}" class="${cls}" aria-label="${esc(s.label)} ${esc(s.value)}"><circle class="st" cx="${x}" cy="${y}" r="8.5"/><text class="val ${s.cls}" x="${x}" y="${y - 20}" text-anchor="middle" data-private>${esc(s.value)}</text><text class="lab" x="${x}" y="${y + 30}" text-anchor="middle">${s.label}</text><rect x="${x - 50}" y="${y - 42}" width="100" height="80" fill="transparent"/></a>`;
    const train = open && fx.level() === "full" && !matchMedia("(prefers-reduced-motion: reduce)").matches
      ? `<circle class="train" r="3"><animateMotion dur="${9 + i * 1.7}s" repeatCount="indefinite" path="${inPath + outPath.replace(/^M[\d.]+ [\d.]+/, "")}"/></circle>` : "";
    return { tracks: `<g data-line="${l.n}"><path class="ln" d="${inPath}"/><path class="ln ${open ? "" : "cut"}" d="${outPath}"/>${train}</g>`,
      over: `<g data-line="${l.n}"><a href="#/${l.stations[0].href}" class="nm"><rect x="0" y="${y - 16}" width="116" height="32" rx="7"/><text x="58" y="${y + 5.5}" text-anchor="middle">${l.name}</text></a>
        ${l.stations.map((s, k) => station(s, xs[k])).join("")}${station(l.end, endX, "end")}
        ${l.mode === "assisted" ? `<circle class="stop" cx="${gx}" cy="${g}" r="11"/>` : ""}</g>` };
  });
  return `<svg class="nmap" viewBox="0 0 ${W} ${H}" role="group" aria-label="Карта на бизнеса">
    ${body.map((b) => b.tracks).join("")}
    <a href="#/approvals"><rect class="gate" x="${gx - 27}" y="88" width="54" height="${gateY[3] - 88 + 36}" rx="27"/>
      <text class="gname" x="${gx}" y="50" text-anchor="middle">Ти решаваш</text><text class="lab" x="${gx}" y="70" text-anchor="middle">${pending ? `${pending} ${pending === 1 ? "чака" : "чакат"}` : "нищо не чака"}</text></a>
    ${list.map((l, i) => (l.mode === "autonomous" ? `<path class="ln" data-line="${l.n}" d="M${gx - 30} ${gateY[i]}h60"/>` : "")).join("")}
    ${body.map((b) => b.over).join("")}
  </svg>`;
}
/** Narrow screens: the same lines from top to bottom. */
const tallMap = (list) => `<div class="vmap">${list.map((l) => `<section class="vline" data-line="${l.n}"><h3><span class="bullet">${l.n}</span>${l.name}<small>${MODE_NOTE[l.mode]}</small></h3>
  <ol>${[...l.stations, { ...l.end, end: true }].map((s) => `<li class="${s.end ? "end" : ""}"><a href="#/${s.href}"><span>${s.label}</span><b class="${s.cls}" data-private>${esc(s.value)}</b></a></li>`).join("")}</ol></section>`).join("")}</div>`;

const KEY = `<div class="map-key">
  <span><svg viewBox="0 0 44 16"><path d="M4 8h36"/></svg>минава само</span>
  <span><svg viewBox="0 0 44 16"><path d="M4 8h36"/><circle cx="22" cy="8" r="6"/></svg>спира при теб за одобрение</span>
  <span><svg viewBox="0 0 44 16"><path d="M4 8h14"/><path d="M24 8h18" stroke-dasharray="1 9"/></svg>изключено или само ръчно</span>
  <a href="#/autopilot">Промени режимите</a></div>`;

/** First steps: three routes, one per kind of work. A stop is done only when the thing really exists. */
const ROUTES = [
  { n: 3, name: "Трейдинг", steps: [
    ["data", "Зареди пазар", "Безплатни исторически свещи за крипто или твой CSV файл.", "backtest"],
    ["strategy", "Направи стратегия", "Сглоби правила за вход и изход и ги пробвай върху историята.", "backtest"],
    ["validated", "Провери я честно", "Лабораторията я тества върху данни, които не е виждала.", "lab"],
    ["running", "Пусни я в симулация", "Търгува с измислени пари, за да видиш как се държи.", "runner"]] },
  { n: 4, name: "Магазин", steps: [
    ["product", "Добави продукт", "NEXORA оценява идеята и смята реалната печалба.", "research"],
    ["supplier", "Намери доставчик", "Реална цена и срок на доставка от CJ Dropshipping.", "suppliers"],
    ["store", "Свържи Shopify", "Поръчките и продуктите се синхронизират сами.", "stores"],
    ["listed", "Качи го като чернова", "Ти решаваш кога да излезе в продажба.", "stores"]] },
  { n: 2, name: "Абонаменти и клиенти", steps: [
    ["offer", "Опиши какво продаваш", "Името на услугата или софтуера, за който плащат клиентите.", "saas"],
    ["plan", "Сложи цена", "Един план стига за начало.", "saas"],
    ["client", "Създай първия клиент", "Получава собствен портал за запитванията си.", "leadpilot"],
    ["subscriber", "Запиши абонамента", "Оттук нататък виждаш приходите и кой е на път да се откаже.", "saas"]] },
];
const startPref = (v) => { try { return v === undefined ? localStorage.getItem("nx.start") : localStorage.setItem("nx.start", v); } catch { return null; } };

function firstSteps(s) {
  const pref = startPref();
  if (!s || pref === "off" || ROUTES.some((r) => r.steps.every(([k]) => s[k]))) return "";
  const r = ROUTES.find((x) => String(x.n) === pref) || ROUTES[0];
  const now = r.steps.findIndex(([k]) => !s[k]);
  return `<header><h2>Откъде да започнеш</h2><div class="start-pick" role="group" aria-label="Избери посока">${ROUTES.map((x) => `<button type="button" data-start="${x.n}" data-line="${x.n}" aria-pressed="${x === r}"><span class="bullet">${x.n}</span>${x.name}</button>`).join("")}</div><button type="button" class="btn ghost small" data-start="off">Скрий</button></header>
    <ol data-line="${r.n}">${r.steps.map(([k, name, why, href], i) => `<li class="${s[k] ? "done" : i === now ? "now" : ""}"><b>${name}</b>${s[k] ? `<small>Готово</small>` : `<small>${why}</small>${i === now ? `<a class="btn primary small" href="#/${href}">Отвори</a>` : ""}`}</li>`).join("")}</ol>`;
}

export const home = {
  mount(el) {
    el.innerHTML = `
      <div class="home-top">
        <div><h1 id="hm-greet">${greeting()}</h1><p id="hm-summary">Зареждам…</p></div>
        <form id="hm-ask" class="home-ask"><input placeholder="Попитай Nexora, напр. „как върви денят?“" aria-label="Попитай Nexora" autocomplete="off" /><button class="btn primary">Питай</button></form>
      </div>
      <section class="panel home-start" id="hm-start" hidden></section>
      <section class="panel home-map"><div id="hm-map"></div>${KEY}</section>
      <div class="home-row">
        <section class="panel"><header class="panel-head"><h2>Нужно е внимание</h2><em id="hm-att-n"></em></header><div id="hm-att"></div></section>
        <section class="panel home-eq"><header class="panel-head"><h2>Търговска сметка</h2><em id="hm-venue"></em></header><b id="hm-equity" data-private></b><div class="note" id="hm-ret"></div><canvas id="hm-eq"></canvas></section>
        <section class="panel"><header class="panel-head"><h2>Кой какво може сам</h2><em id="hm-mode"></em></header><div id="hm-ap"></div></section>
      </div>`;
    $("#hm-ask", el).addEventListener("submit", (e) => {
      e.preventDefault();
      const i = $("input", e.target);
      if (i.value.trim()) emit("assistant:ask", i.value.trim());
      i.value = "";
    });
    $("#hm-start", el).addEventListener("click", (e) => {
      const b = e.target.closest("[data-start]");
      if (!b) return;
      startPref(b.dataset.start);
      this.drawStart(el, this.data);
      $(`[data-start="${b.dataset.start}"]`, el)?.focus();
    });
    on("home:data", (d) => {
      if (el.isConnected && el.classList.contains("active")) this.render(el, d);
    });
    // opening or closing the menu changes the width without a window resize
    new ResizeObserver(() => this.data && this.drawMap(el, this.data)).observe($("#hm-map", el));
  },
  async refresh(el) {
    this.render(el, await api("/home"));
  },
  drawStart(el, d) {
    const box = $("#hm-start", el), html = firstSteps(d.start);
    if (html !== this.startHtml) box.innerHTML = this.startHtml = html;
    box.hidden = !html;
  },
  drawMap(el, d) {
    const box = $("#hm-map", el), W = Math.round(box.clientWidth);
    const sig = `${W}|${fx.level()}|${JSON.stringify([d.trading, d.shop, d.orders, d.ads, d.autopilot])}`;
    if (!W || sig === this.sig) return; // unchanged: keep the trains running
    this.sig = sig;
    const list = lines(d);
    box.innerHTML = W >= 840 ? wideMap(list, d.autopilot.pending, W) : tallMap(list);
  },
  render(el, d) {
    this.data = d;
    const ap = d.autopilot, t = d.trading;
    $("#hm-greet", el).textContent = greeting();
    const urgent = d.attention.filter((a) => a.level !== "info").length;
    $("#hm-summary", el).innerHTML = ap.emergency
      ? `<b class="neg">EMERGENCY STOP е активен.</b> Всичко автоматично е спряно.`
      : urgent
        ? `<b>${urgent}</b> ${urgent === 1 ? "нещо иска" : "неща искат"} твоето внимание${ap.pending ? `, от тях <b>${ap.pending}</b> чакат одобрение` : ""}.`
        : `Всичко е под контрол.`;
    this.drawStart(el, d);
    this.drawMap(el, d);
    $("#hm-att-n", el).textContent = d.attention.length || "";
    $("#hm-att", el).innerHTML = d.attention.length
      ? d.attention.map((a) => `<a class="att ${a.level}" href="${a.href}"><i></i><span><small>${esc(a.area)}</small>${esc(a.text)}</span><em>→</em></a>`).join("")
      : `<p class="home-ok">Няма нищо спешно. Спокоен ден.</p>`;
    const ret = t.startingBalance ? ((t.equity - t.startingBalance) / t.startingBalance) * 100 : 0;
    $("#hm-venue", el).textContent = t.halted ? "Спряна" : t.mode === "mt5demo" ? "MT5 демо" : t.mode === "paper" ? "Симулация" : t.mode;
    $("#hm-equity", el).textContent = fmt.money(t.equity, t.currency);
    $("#hm-ret", el).innerHTML = `<span class="${fmt.cls(ret)}">${fmt.signed(ret, 1)}%</span> от старта`;
    lineChart($("#hm-eq", el), [{ points: t.equityHistory.map((y, x) => ({ x, y })), color: "var(--l3)", fill: true }], { baseline: t.startingBalance });
    $("#hm-mode", el).textContent = ap.emergency ? "STOP" : `Глобално: ${MODE[ap.globalMode]}`;
    $("#hm-ap", el).innerHTML = ENG.map(([k, name, n]) => { const m = effective(ap, k); return `<div class="eng ${m}" data-line="${n}"><span class="bullet"></span>${name}<b>${MODE[m]}</b></div>`; }).join("")
      + `<div class="eng" data-line="2"><span class="bullet"></span>AI разход днес<b data-private>$${d.ai.spendToday} от $${d.ai.budgetDay}</b></div>`;
  },
};
