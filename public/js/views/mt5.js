import { $, esc, fmt, api, withBusy, toast, copyText } from "../ui.js";
import { store } from "../store.js";

const CMD_STATUS = { pending: "чака EA", sent: "изпратена", done: "изпълнена", failed: "отказана", expired: "изтекла", unknown: "без отговор" };
const CMD_CLS = { pending: "test", sent: "test", done: "ok", failed: "err", expired: "warn", unknown: "warn" };

export const mt5View = {
  info: null,
  showToken: false,
  async load() {
    this.info = await api("/mt5");
  },
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>MT5 Bridge</h1><p>Expert Advisor в MetaTrader 5 изпълнява одобрените от риск мениджъра сигнали. <b>Само на демо акаунт</b> — EA-то и сървърът отказват реален акаунт. SL и TP се поставят при брокера, а затворените сделки отиват автоматично в дневника.</p></div>
        <div class="actions"><button class="btn danger" id="m5-closeall">■ ЗАТВОРИ ВСИЧКИ NEXORA ПОЗИЦИИ</button></div></div>
      <div class="kpis" id="m5-kpis"></div>
      <div id="m5-block"></div>
      <div class="grid g2">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">SETUP</span><h2>НАСТРОЙКА В 5 СТЪПКИ</h2></header>
            <div class="list">
              <div class="item"><div class="head"><b>1 · Инсталирай EA-то</b></div><div class="sub">Копира <code>NexoraBridge.mq5</code> в MQL5/Experts/NEXORA и го компилира с MetaEditor на избрания терминал.</div><div id="m5-terms" class="list" style="margin-top:8px"></div>
                <div class="sub" style="margin-top:6px">Или ръчно: <a href="/api/mt5/ea" style="color:var(--lc)">изтегли NexoraBridge.mq5</a> → File › Open Data Folder › MQL5 › Experts → отвори в MetaEditor → Compile (F7).</div></div>
              <div class="item"><div class="head"><b>2 · Разреши WebRequest</b></div><div class="sub">MT5 → Tools › Options › Expert Advisors → отметни <i>Allow WebRequest for listed URL</i> и добави:</div>
                <div class="code" id="m5-url"></div><button class="chip" id="m5-copyurl">⧉ КОПИРАЙ URL</button></div>
              <div class="item"><div class="head"><b>3 · Включи Algo Trading</b></div><div class="sub">Бутонът <i>Algo Trading</i> в лентата на MT5 трябва да е зелен.</div></div>
              <div class="item"><div class="head"><b>4 · Пусни EA-то на графика</b></div><div class="sub">Navigator › Expert Advisors › NEXORA › <b>NexoraBridge</b> → провлачи върху който и да е график → таб <i>Inputs</i> → <b>Token</b> = токена по-долу → OK. Отметни <i>Allow Algo Trading</i> в таб Common.</div>
                <div class="code" id="m5-token"></div><div class="row-flex"><button class="chip" id="m5-show">👁 ПОКАЖИ</button><button class="chip" id="m5-copytok">⧉ КОПИРАЙ ТОКЕНА</button><button class="chip" id="m5-rotate">⟲ НОВ ТОКЕН</button></div></div>
              <div class="item"><div class="head"><b>5 · Превключи NEXORA на MT5 DEMO</b></div><div class="sub">Рискът се смята спрямо демо акаунта. Задай началния баланс равен на началния баланс на демото (за drawdown лимита).</div>
                <div class="row-flex" style="margin-top:8px"><button class="btn small" id="m5-start">ВЗЕМИ БАЛАНСА ОТ MT5</button><button class="btn primary small" id="m5-mode"></button></div></div>
            </div>
          </section>
          <section class="panel"><header class="panel-head"><span class="idx">CMD</span><h2>КОМАНДИ КЪМ EA</h2></header><div class="list" id="m5-cmds" style="max-height:360px;overflow:auto"></div></section>
        </div>
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">POS</span><h2>ПОЗИЦИИ В MT5</h2><em id="m5-poscount"></em></header><div id="m5-pos"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">SYM</span><h2>СИМВОЛИ ПРИ БРОКЕРА</h2></header>
            <p class="note" style="margin-top:0">Следят се разрешените символи от Risk Manager. Ако символ липсва, задай <code>SymbolSuffix</code> или <code>SymbolMap</code> (напр. <code>US30=DJ30;NAS100=USTEC</code>) в настройките на EA-то.</p>
            <div class="tbl-wrap" id="m5-syms"></div></section>
        </div>
      </div>
      <div class="disclaimer">⚠ Демо среда за тестване на автоматизацията. Резултатите на демо не гарантират резултати на реален акаунт (изпълнение, slippage, спредове). Реалното изпълнение не е включено в тази фаза.</div>`;

    $("#m5-copyurl", el).addEventListener("click", () => copyText(this.info.url, "URL-ът е копиран"));
    $("#m5-copytok", el).addEventListener("click", () => copyText(this.info.token, "Токенът е копиран"));
    $("#m5-show", el).addEventListener("click", () => { this.showToken = !this.showToken; this.renderStatic(el); });
    $("#m5-rotate", el).addEventListener("click", async () => {
      if (!confirm("Нов токен? EA-то спира да се свързва, докато не въведеш новия токен в неговите Inputs.")) return;
      this.info.token = (await api("/mt5/rotate-token", { method: "POST" })).token;
      this.showToken = true;
      this.renderStatic(el);
    });
    $("#m5-terms", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-term]");
      if (!b) return;
      const r = await withBusy(b, () => api("/mt5/install", { method: "POST", body: { terminalId: b.dataset.term } }));
      toast(r.ok && !r.compiled ? "Файлът е копиран. Отвори MetaEditor, намери Experts › NEXORA › NexoraBridge и натисни Compile (F7)." : r.ok ? "EA-то е инсталирано и компилирано. В MT5: Navigator › десен бутон › Refresh." : `Проблем: ${r.summary || ""}`, r.ok ? "ok" : "error");
      if (!r.ok && r.log) console.warn(r.log);
      await this.load();
      this.renderStatic(el);
    });
    $("#m5-start", el).addEventListener("click", async (e) => {
      const acc = store.trading?.mt5?.account;
      if (!acc) return toast("EA-то още не е свързано.", "error");
      if (!confirm(`Начален баланс за drawdown лимита = ${fmt.money(acc.balance, acc.currency)}?`)) return;
      await withBusy(e.currentTarget, () => api("/trading/config", { method: "PUT", body: { startingBalance: acc.balance, accountCurrency: acc.currency } }));
      toast("Началният баланс е обновен.", "ok");
    });
    $("#m5-mode", el).addEventListener("click", async (e) => {
      const on = store.trading.config.mode === "mt5demo";
      if (!on && !confirm("Превключване на MT5 DEMO?\n\nОдобрените сигнали ще се изпълняват в MetaTrader 5 на демо акаунта, а не в paper симулацията. Paper дневникът се пази отделно.")) return;
      await withBusy(e.currentTarget, () => api("/trading/config", { method: "PUT", body: { mode: on ? "paper" : "mt5demo" } }));
    });
    $("#m5-closeall", el).addEventListener("click", async (e) => {
      if (!confirm("Затваряне на ВСИЧКИ позиции, отворени от NEXORA в MT5?")) return;
      await withBusy(e.currentTarget, () => api("/mt5/close-all", { method: "POST" }));
      toast("Командата е изпратена към EA.", "ok");
    });
    $("#m5-block", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-pin]");
      if (!b) return;
      const acc = store.trading?.mt5?.account;
      if (!confirm(`NEXORA ще търгува на акаунт #${acc.login} (${acc.server}).

Внимание: prop challenge акаунтите (напр. FTMO) също са „демо“ в MT5. Продължи само ако искаш NEXORA да търгува точно на този акаунт.`)) return;
      await withBusy(b, () => api("/mt5/pin", { method: "POST" }));
    });
    $("#m5-pos", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-ticket]");
      if (!b || !confirm(`Затваряне на позиция #${b.dataset.ticket}?`)) return;
      await withBusy(b, () => api(`/mt5/close/${b.dataset.ticket}`, { method: "POST" }));
    });
    this.load().then(() => this.renderStatic(el)).catch((err) => toast(err.message, "error"));
  },
  renderStatic(el) {
    if (!this.info) return;
    const i = this.info;
    $("#m5-url", el).textContent = i.url;
    $("#m5-token", el).textContent = this.showToken ? i.token : i.token.slice(0, 4) + "•".repeat(20);
    $("#m5-terms", el).innerHTML = i.terminals.length
      ? i.terminals.map((t) => `<div class="row-flex"><span><b>${esc(t.name)}</b> <span class="note">${t.installed ? `· инсталиран ${fmt.dt(t.installedAt)}` : ""}</span></span><button class="btn small ${t.installed ? "ghost" : "primary"}" data-term="${esc(t.id)}">${t.installed ? "ОБНОВИ" : t.canCompile ? "ИНСТАЛИРАЙ + КОМПИЛИРАЙ" : "КОПИРАЙ EA-ТО"}</button></div>`).join("")
      : `<div class="note warn">Не е намерен MetaTrader 5 на този компютър.</div>`;
  },
  refresh(el) {
    const m = store.trading?.mt5;
    const cfg = store.trading?.config;
    if (!m || !cfg) return;
    const a = m.account;
    const cur = a?.currency || cfg.accountCurrency;
    const ago = m.lastSeen ? Math.round((Date.now() - m.lastSeen) / 1000) : null;
    const state = m.ready ? ["СВЪРЗАН", "pos"] : m.connected ? ["БЛОКИРАН", "warnc"] : ["OFFLINE", "neg"];
    $("#m5-kpis", el).innerHTML = `
      <div class="kpi"><span>Мост</span><b class="${state[1]}">${state[0]}</b><small>${m.lastSeen ? `последно ${ago}s · EA ${esc(m.version || "?")}${m.version && m.version < "1.1" ? ' · <span class="warnc">обнови до v1.1</span>' : ""}` : "EA-то не е свързвано"}</small></div>
      <div class="kpi"><span>Акаунт</span><b>${a ? "#" + a.login : "—"}</b><small>${a ? `${esc(a.server)} · <span class="${m.demo ? "pos" : "neg"}">${a.tradeMode.toUpperCase()}</span>${m.pinnedLogin ? ` · 🔒 #${m.pinnedLogin}` : ""}` : "—"}</small></div>
      <div class="kpi"><span>Equity</span><b>${a ? fmt.money(a.equity, cur) : "—"}</b><small>${a ? `баланс ${fmt.money(a.balance, cur)} · 1:${a.leverage}` : ""}</small></div>
      <div class="kpi"><span>Позиции</span><b>${m.positions.length}</b><small>${m.positions.filter((p) => p.magic === m.magic).length} от NEXORA</small></div>
      <div class="kpi"><span>Режим NEXORA</span><b class="${cfg.mode === "mt5demo" ? "pos" : ""}">${cfg.mode === "mt5demo" ? "MT5 DEMO" : cfg.mode.toUpperCase()}</b><small>${cfg.mode === "mt5demo" ? "сигналите отиват в MT5" : "MT5 само подава цени"}</small></div>`;
    const mismatch = a && a.login !== m.pinnedLogin && m.demo && m.connected;
    $("#m5-block", el).innerHTML = m.blocked && m.lastSeen
      ? `<div class="dc-warning" style="margin-bottom:14px">⚠ ${esc(m.blocked)} ${mismatch ? `<button class="btn small" data-pin style="margin-left:10px">ТЪРГУВАЙ НА #${a.login}</button>` : ""}</div>`
      : "";
    const modeBtn = $("#m5-mode", el);
    modeBtn.textContent = cfg.mode === "mt5demo" ? "ВЪРНИ НА PAPER" : "ВКЛЮЧИ MT5 DEMO РЕЖИМ";
    modeBtn.className = `btn small ${cfg.mode === "mt5demo" ? "ghost" : "primary"}`;
    $("#m5-closeall", el).disabled = !m.connected;

    $("#m5-poscount", el).textContent = `${m.positions.length} ОТВОРЕНИ`;
    $("#m5-pos", el).innerHTML = m.positions.length
      ? `<div class="list">${m.positions.map((p) => `<div class="item"><div class="head"><b>${esc(p.symbol)} <span class="tag ${p.type}">${p.type}</span> ${p.volume} лота ${p.magic === m.magic ? '<span class="tag test">NEXORA</span>' : '<span class="tag research">ръчна</span>'}</b><b class="${fmt.cls(p.profit)}">${fmt.money(p.profit, cur)}</b></div>
          <div class="sub">#${p.ticket} · вход ${p.open} · сега ${p.price} · SL ${p.sl || '<span class="neg">няма</span>'} · TP ${p.tp || "—"}</div>
          <div class="row-flex" style="margin-top:6px;justify-content:flex-end"><button class="chip" data-ticket="${p.ticket}" style="flex:none">ЗАТВОРИ</button></div></div>`).join("")}</div>`
      : `<div class="note">Няма отворени позиции.</div>`;

    $("#m5-syms", el).innerHTML = m.symbols.length
      ? `<table class="tbl"><thead><tr><th>NEXORA</th><th>Брокер</th><th class="num">Bid / Ask</th><th class="num">Tick value</th><th class="num">Лотове мин/стъпка</th></tr></thead><tbody>
        ${m.symbols.map((s) => s.broker ? `<tr><td>${esc(s.nx)}</td><td class="pos">${esc(s.broker)}</td><td class="num">${s.bid} / ${s.ask}</td><td class="num">${fmt.num(s.tickValueLoss, 4)} / ${s.tickSize}</td><td class="num">${s.volumeMin} / ${s.volumeStep}</td></tr>` : `<tr><td>${esc(s.nx)}</td><td class="neg" colspan="4">не е намерен при брокера</td></tr>`).join("")}</tbody></table>`
      : `<div class="note">Списъкът се попълва, когато EA-то се свърже.</div>`;

    $("#m5-cmds", el).innerHTML = m.commands.length
      ? m.commands.map((c) => `<div class="item"><div class="head"><b>${c.type.toUpperCase()} ${esc(c.symbol || (c.ticket ? "#" + c.ticket : "всички"))} ${c.side ? `<span class="tag ${c.side}">${c.side}</span>` : ""} ${c.lots ? c.lots + " лота" : ""}</b><span class="tag ${CMD_CLS[c.status]}">${CMD_STATUS[c.status] || c.status}</span></div>
          <div class="sub">${fmt.dt(c.createdAt)}${c.sl ? ` · SL ${c.sl}` : ""}${c.tp ? ` · TP ${c.tp}` : ""}${c.strategy ? ` · ${esc(c.strategy)}` : ""}${c.message ? ` · ${esc(c.message)}` : ""}</div></div>`).join("")
      : `<div class="note">Още няма команди.</div>`;
  },
};
