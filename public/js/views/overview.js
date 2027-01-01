import { $, esc, fmt, emit, meter, lineChart } from "../ui.js";
import { store } from "../store.js";
import { signalItem } from "./trading.js";
import { automationList, AGENTS } from "./system.js";

const verdictColor = (v) => ({ strong: "#34d399", test: "#22d3ee", risky: "#f59e0b", skip: "#f43f5e" })[v] || "#6b8a9a";

function greeting() {
  const h = new Date().getHours();
  return h < 5 ? "Късна нощ, шефе" : h < 12 ? "Добро утро, шефе" : h < 18 ? "Добър ден, шефе" : "Добър вечер, шефе";
}

export const overview = {
  mount(el) {
    el.innerHTML = `
      <div class="hero">
        <div>
          <h1 id="ov-greet">${greeting()}</h1>
          <p>NEXORA · Trading, Commerce и AI Core в един команден център.</p>
          <form id="ov-ask"><input placeholder="Попитай NEXORA: как върви акаунтът днес? кой продукт да тествам?" /><button class="btn primary">◉ ПИТАЙ</button></form>
        </div>
        <a class="hero-orb" href="#/assistant" title="AI Assistant"><span></span></a>
      </div>
      <div class="kpis" id="ov-kpis"></div>
      <div class="grid g2">
        <section class="panel"><header class="panel-head"><span class="idx">TR</span><h2>TRADING PERFORMANCE</h2><a class="chip" href="#/journal">ДНЕВНИК →</a></header>
          <canvas id="ov-eq" class="chart chart-h220"></canvas><div id="ov-trstats" class="econ"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">CM</span><h2>COMMERCE PERFORMANCE</h2><a class="chip" href="#/research">ПРОДУКТИ →</a></header>
          <div id="ov-products" class="hbars"></div></section>
      </div>
      <div class="grid g3" style="margin-top:14px">
        <section class="panel"><header class="panel-head"><span class="idx">RK</span><h2>РИСК ЛИМИТИ</h2><a class="chip" href="#/risk">RISK →</a></header><div id="ov-risk"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">SG</span><h2>ПОСЛЕДНИ СИГНАЛИ</h2></header><div id="ov-sig" class="list" style="max-height:300px;overflow:auto"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">LG</span><h2>АКТИВНОСТ</h2></header><ol class="activity" id="ov-act" style="max-height:300px"></ol></section>
      </div>`;
    $("#ov-ask", el).addEventListener("submit", (e) => {
      e.preventDefault();
      const input = $("input", e.target);
      if (input.value.trim()) emit("assistant:ask", input.value.trim());
      input.value = "";
    });
  },
  refresh(el) {
    const t = store.trading;
    if (!t) return;
    const a = t.account, s = t.stats, cur = t.config.accountCurrency;
    const money = (n) => fmt.money(n, cur);
    const ret = ((a.equity - t.config.startingBalance) / t.config.startingBalance) * 100;
    const products = store.products;
    const autos = automationList();
    const aiOn = store.ai?.enabled;
    $("#ov-greet", el).textContent = greeting();
    $("#ov-kpis", el).innerHTML = `
      <div class="kpi"><span>Trading Bots</span><b>${t.strategies.filter((x) => x.enabled).length} / ${t.strategies.length}</b><small>активни / общо</small></div>
      <div class="kpi"><span>${a.venue === "mt5" ? "MT5 Demo Equity" : "Paper Equity"}</span><b>${money(a.equity)}</b><small class="${fmt.cls(ret)}">${fmt.signed(ret)}% от старта</small></div>
      <div class="kpi"><span>Днес</span><b class="${fmt.cls(a.todayPnl)}">${money(a.todayPnl)}</b><small>${a.positions.length} отворени · риск ${money(a.openRisk)}</small></div>
      <div class="kpi"><span>Сделки</span><b>${s.trades}</b><small>win ${fmt.pct(s.winRate)} · PF ${s.profitFactor ?? "—"}</small></div>
      <div class="kpi violet"><span>Продукти</span><b>${products.length}</b><small>${products.filter((p) => p.status === "winner").length} победители · ${products.filter((p) => p.status === "testing").length} в тест</small></div>
      <div class="kpi violet"><span>Automations</span><b>${autos.filter((x) => x.on).length}</b><small>от ${autos.length} конфигурирани</small></div>
      <div class="kpi violet"><span>AI Agents</span><b>${aiOn ? AGENTS.length : 0}</b><small>${aiOn ? "онлайн" : "офлайн — няма API ключ"}</small></div>`;
    lineChart($("#ov-eq", el), [{ points: t.equityHistory.map((p, i) => ({ x: i, y: p.equity })), color: "#22d3ee", fill: "rgba(34,211,238,0.22)" }], { baseline: t.config.startingBalance });
    $("#ov-trstats", el).innerHTML = `
      <div><span>Нетно</span><b class="${fmt.cls(s.netPnl)}">${money(s.netPnl)}</b></div>
      <div><span>Очакване</span><b>${money(s.expectancy)}</b></div>
      <div><span>Ср. R</span><b>${fmt.signed(s.avgR)}</b></div>
      <div><span>Max DD</span><b class="neg">${fmt.pct(s.maxDrawdownPct, 2)}</b></div>`;
    const top = [...products].sort((x, y) => y.score - x.score).slice(0, 7);
    $("#ov-products", el).innerHTML = top.length
      ? top.map((p) => `<div class="hbar"><span class="name">${esc(p.name)} <span class="note">· ${fmt.eur(p.profit.profit)}/поръчка</span></span><b style="color:${verdictColor(p.verdict)}">${p.score}</b><div class="bar"><i style="width:${p.score}%;background:${verdictColor(p.verdict)}"></i></div></div>`).join("")
      : `<div class="empty-big"><b>НЯМА ПРОДУКТИ</b><a href="#/research" style="color:var(--cyan)">Добави първата продуктова идея →</a></div>`;
    $("#ov-risk", el).innerHTML =
      (t.config.halted ? `<div class="dc-warning" style="border-color:var(--err);color:var(--err)">■ ТЪРГОВИЯТА Е СПРЯНА</div>` : "") +
      meter("Дневна загуба", a.dailyLoss + a.openRisk, a.dailyLimit, cur) +
      meter("Общ drawdown", a.totalLoss + a.openRisk, a.ddLimit, cur) +
      meter("Позиции", a.positions.length, t.config.maxOpenPositions);
    $("#ov-sig", el).innerHTML = t.signals.length ? t.signals.slice(0, 8).map(signalItem).join("") : `<div class="note">Още няма сигнали.</div>`;
    $("#ov-act", el).innerHTML = store.activity
      .slice(-30)
      .reverse()
      .map((e) => `<li class="${e.level}"><time>${fmt.time(e.ts)}</time><span class="src">${esc(e.source)}</span><span class="t" title="${esc(e.message)}">${esc(e.message)}</span></li>`)
      .join("");
  },
};
