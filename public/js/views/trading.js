import { $, $$, esc, fmt, api, withBusy, toast, copyText, meter, emit, lineChart, candleChart, emaSeries, rsiSeries } from "../ui.js";
import { store, reloadTrading } from "../store.js";

const T = () => store.trading;
const cur = () => T()?.config?.accountCurrency || "USD";
const money = (n) => fmt.money(n, cur());
const STATUS_BG = { executed: "изпълнен", rejected: "отхвърлен", vetoed: "AI вето", alerted: "известие", closed: "затворен", ignored: "игнориран", received: "получен", queued: "към MT5", failed: "MT5 отказ" };
const DISCLAIMER = `<div class="disclaimer">⚠ Симулация и анализ за обучение, не финансов съвет. Резултатите от бектестове и paper търговия не гарантират бъдеща доходност. Реална търговия с ливъридж може да доведе до загуба на целия капитал.</div>`;

function datasetOptions(selected) {
  const ds = T()?.datasets || [];
  if (!ds.length) return `<option value="">— няма заредени данни —</option>`;
  return ds.map((d) => `<option value="${d.id}" ${d.id === selected ? "selected" : ""}>${esc(d.name)} · ${d.bars} св. · ${d.source}</option>`).join("");
}

async function addDataset(kind, body, btn) {
  const meta = await withBusy(btn, () => api(`/datasets/${kind}`, { method: "POST", body }));
  T().datasets = [meta, ...(T().datasets || []).filter((d) => d.id !== meta.id)];
  toast(`Заредени ${meta.bars} свещи · ${meta.name}`, "ok");
  emit("datasets", meta.id);
  return meta;
}

function dataSourceForm(prefix) {
  return `
    <div class="field"><label>Набор от данни</label><select id="${prefix}-ds"></select></div>
    <div class="tabs" style="margin-top:12px" id="${prefix}-srctabs"><button class="on" data-t="binance">BINANCE</button><button data-t="csv">CSV</button><button data-t="synthetic">SYNTHETIC</button></div>
    <div data-src="binance" class="row-flex">
      <input id="${prefix}-bsym" value="BTCUSDT" title="Символ в Binance (крипто)" />
      <select id="${prefix}-bint">${["15m", "1h", "4h", "1d"].map((i) => `<option ${i === "1h" ? "selected" : ""}>${i}</option>`).join("")}</select>
      <input id="${prefix}-bbars" type="number" value="1500" min="100" max="3000" step="100" title="Брой свещи" />
      <button class="btn small" id="${prefix}-bload">ЗАРЕДИ</button>
    </div>
    <div data-src="csv" hidden>
      <div class="row-flex"><input type="file" id="${prefix}-csv" accept=".csv,.txt" /><button class="btn small" id="${prefix}-cload">КАЧИ</button></div>
      <p class="note">TradingView → свещите → ⋯ → <b>Export chart data</b>. Колони: time, open, high, low, close. Така тестваш форекс, злато и индекси.</p>
    </div>
    <div data-src="synthetic" hidden>
      <div class="row-flex"><input id="${prefix}-sbars" type="number" value="3000" min="200" max="10000" step="500" /><button class="btn small" id="${prefix}-sload">ГЕНЕРИРАЙ</button></div>
      <p class="note warn">Изкуствени данни (случайно блуждаене) — само за пробване на инструментите, не за оценка на стратегия.</p>
    </div>`;
}

function wireDataSource(el, prefix, onLoaded) {
  const sel = $(`#${prefix}-ds`, el);
  const fill = (selId) => (sel.innerHTML = datasetOptions(selId ?? sel.value));
  fill();
  sel.addEventListener("change", () => onLoaded(sel.value));
  $$(`#${prefix}-srctabs button`, el).forEach((b) =>
    b.addEventListener("click", () => {
      $$(`#${prefix}-srctabs button`, el).forEach((x) => x.classList.toggle("on", x === b));
      $$("[data-src]", el).forEach((p) => (p.hidden = p.dataset.src !== b.dataset.t));
    }),
  );
  $(`#${prefix}-bload`, el).addEventListener("click", async (e) => {
    const m = await addDataset("binance", { symbol: $(`#${prefix}-bsym`, el).value, interval: $(`#${prefix}-bint`, el).value, bars: +$(`#${prefix}-bbars`, el).value }, e.currentTarget);
    fill(m.id);
    onLoaded(m.id);
  });
  $(`#${prefix}-cload`, el).addEventListener("click", async (e) => {
    const file = $(`#${prefix}-csv`, el).files[0];
    if (!file) return toast("Избери CSV файл.", "error");
    if (file.size > 12e6) return toast("Файлът е над 12 MB.", "error");
    const m = await addDataset("csv", { name: file.name.replace(/\.(csv|txt)$/i, ""), csv: await file.text() }, e.currentTarget);
    fill(m.id);
    onLoaded(m.id);
  });
  $(`#${prefix}-sload`, el).addEventListener("click", async (e) => {
    const m = await addDataset("synthetic", { bars: +$(`#${prefix}-sbars`, el).value }, e.currentTarget);
    fill(m.id);
    onLoaded(m.id);
  });
  return { refill: fill, get value() { return sel.value; } };
}

// ═══════════════════ MARKET ANALYSIS ═══════════════════════

const market = {
  ds: null,
  candles: [],
  levels: [],
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Пазари и анализ</h1><p>Свещи, EMA 20/50/200 и RSI. AI прочита техническата картина и дава сценарии с условия за невалидност — анализ, не препоръка за сделка.</p></div></div>
      <div class="grid g-side">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">DATA</span><h2>ПАЗАРНИ ДАННИ</h2></header>${dataSourceForm("mk")}</section>
          <section class="panel"><header class="panel-head"><span class="idx">SNAP</span><h2>ИНДИКАТОРИ</h2></header><div id="mk-snap" class="note">Зареди данни.</div></section>
          <section class="panel"><header class="panel-head"><span class="idx">AI</span><h2>AI MARKET ANALYSIS</h2></header>
            <textarea id="mk-q" rows="2" placeholder="Допълнителен въпрос (по желание): напр. къде е разумен stop за лонг?"></textarea>
            <button class="btn primary" id="mk-run" style="margin-top:8px;width:100%">⌁ АНАЛИЗИРАЙ</button>
          </section>
        </div>
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">CHART</span><h2 id="mk-title">—</h2>
            <div class="legend"><span><i style="background:var(--s1)"></i>EMA 20</span><span><i style="background:var(--s2)"></i>EMA 50</span><span><i style="background:var(--warn)"></i>EMA 200</span></div></header>
            <canvas id="mk-chart" class="chart chart-h420"></canvas>
          </section>
          <section class="panel" id="mk-ai-panel" hidden><header class="panel-head"><span class="idx">AI</span><h2>АНАЛИЗ</h2><em id="mk-bias"></em></header><div id="mk-ai"></div>${DISCLAIMER}</section>
        </div>
      </div>`;
    this.src = wireDataSource(el, "mk", (id) => this.load(el, id));
    $("#mk-run", el).addEventListener("click", (e) => this.analyze(el, e.currentTarget));
    if (this.src.value) this.load(el, this.src.value);
  },
  refresh(el) {
    this.src.refill();
    if (this.candles.length) this.draw(el);
  },
  async load(el, id) {
    if (!id) return;
    this.ds = id;
    this.levels = [];
    const { meta, candles } = await api(`/datasets/${id}/candles?last=600`);
    this.candles = candles;
    $("#mk-title", el).textContent = meta.name;
    $("#mk-ai-panel", el).hidden = true;
    this.draw(el);
    const closes = candles.map((c) => c.c);
    const n = closes.length - 1;
    const e20 = emaSeries(closes, 20), e50 = emaSeries(closes, 50), e200 = emaSeries(closes, 200), r = rsiSeries(closes);
    const trend = e20[n] > e50[n] ? (closes[n] > e200[n] ? "ВЪЗХОДЯЩ" : "СМЕСЕН ↑") : closes[n] < e200[n] ? "НИЗХОДЯЩ" : "СМЕСЕН ↓";
    $("#mk-snap", el).innerHTML = `<dl class="kv">
      <div><dt>ПОСЛЕДНА</dt><dd>${fmt.num(closes[n], 5)}</dd></div>
      <div><dt>ТРЕНД</dt><dd>${trend}</dd></div>
      <div><dt>RSI 14</dt><dd>${fmt.num(r[n], 1)}</dd></div>
      <div><dt>EMA 20 / 50</dt><dd>${fmt.num(e20[n], 4)} / ${fmt.num(e50[n], 4)}</dd></div>
      <div><dt>EMA 200</dt><dd>${fmt.num(e200[n], 4)}</dd></div>
      <div><dt>ПРОМЯНА 50 СВ.</dt><dd class="${fmt.cls(closes[n] - closes[n - 50])}">${fmt.pct(((closes[n] - closes[n - 50]) / closes[n - 50]) * 100, 2)}</dd></div>
    </dl>`;
  },
  draw(el) {
    const c = this.candles;
    const closes = c.map((x) => x.c);
    const show = Math.min(220, c.length);
    const cut = (arr) => arr.slice(-show);
    candleChart($("#mk-chart", el), cut(c), {
      overlays: [
        { values: cut(emaSeries(closes, 20)), color: "var(--s1)" },
        { values: cut(emaSeries(closes, 50)), color: "var(--s2)" },
        { values: cut(emaSeries(closes, 200)), color: "var(--warn)" },
      ],
      rsi: cut(rsiSeries(closes)),
      levels: this.levels,
    });
  },
  async analyze(el, btn) {
    if (!this.ds) return toast("Първо зареди данни.", "error");
    const { analysis, snapshot } = await withBusy(btn, () => api("/market/analyze", { method: "POST", body: { datasetId: this.ds, question: $("#mk-q", el).value } }));
    const panel = $("#mk-ai-panel", el);
    panel.hidden = false;
    if (!analysis) {
      $("#mk-bias", el).textContent = "AI OFFLINE";
      $("#mk-ai", el).innerHTML = `<p class="note warn">AI ядрото е офлайн (липсва ANTHROPIC_API_KEY). Ето суровите данни, които AI-ят би анализирал:</p><div class="code">${esc(JSON.stringify(snapshot, null, 2))}</div>`;
      return;
    }
    const biasCls = { bullish: "pos", bearish: "neg", neutral: "" }[analysis.bias];
    $("#mk-bias", el).innerHTML = `<span class="${biasCls}">${analysis.bias.toUpperCase()}</span>`;
    this.levels = analysis.keyLevels.map((l) => ({ price: l.price, label: l.label }));
    this.draw(el);
    $("#mk-ai", el).innerHTML = `
      <p style="line-height:1.6">${esc(analysis.summary)}</p>
      <div class="grid g2" style="margin-top:10px">
        <div><span class="lbl">КЛЮЧОВИ НИВА</span><div class="list" style="margin-top:6px">${analysis.keyLevels.map((l) => `<div class="item"><div class="head"><b>${fmt.num(l.price, 5)}</b><span class="note">${esc(l.label)}</span></div></div>`).join("")}</div></div>
        <div><span class="lbl">СЦЕНАРИИ</span><div class="list" style="margin-top:6px">${analysis.scenarios.map((s) => `<div class="item"><b>${esc(s.name)}</b><div class="sub">▶ ${esc(s.trigger)}</div><div class="sub neg">✕ ${esc(s.invalidation)}</div></div>`).join("")}</div></div>
      </div>
      <p class="note" style="margin-top:10px"><b>Волатилност:</b> ${esc(analysis.volatility)}</p>
      <p class="note warn"><b>Внимание:</b> ${esc(analysis.caution)}</p>`;
  },
};

// ═══════════════════ STRATEGY BUILDER / BACKTEST ═══════════════════════

const INDICATORS = ["close", "open", "high", "low", "ema:9", "ema:20", "ema:50", "ema:200", "sma:50", "sma:200", "rsi:14", "atr:14", "highest:20", "lowest:20", "highest:55", "lowest:55", "30", "50", "70"];
const OPS = { crosses_above: "пресича нагоре", crosses_below: "пресича надолу", ">": "над (>)", "<": "под (<)" };

const backtest = {
  draft: null,
  result: null,
  mount(el) {
    this.draft ||= structuredClone(T().templates[0]);
    el.innerHTML = `
      <div class="page-head"><div><h1>Конструктор и бектест</h1><p>Изгради стратегия с правила, тествай я върху исторически свещи и я запази като бот. Входът е на следващата свещ (без поглед в бъдещето); ако SL и TP са в една свещ, приема се SL.</p></div></div>
      <datalist id="ind-list">${INDICATORS.map((i) => `<option value="${i}">`).join("")}</datalist>
      <div class="grid g-side">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">RULES</span><h2>СТРАТЕГИЯ</h2></header>
            <div class="field"><label>Шаблон</label><select id="bt-tpl"><option value="">— избери —</option>${T().templates.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join("")}</select></div>
            <div class="form-grid" style="margin-top:8px">
              <div class="field full"><label>Име</label><input id="bt-name" /></div>
              <div class="field full"><label>Описание</label><input id="bt-desc" /></div>
            </div>
            <div class="side-title long" style="margin-top:12px">▲ LONG ВХОД (всички условия) <button class="chip" data-add="long">+ условие</button></div>
            <div class="rules" id="bt-long"></div>
            <div class="side-title short">▼ SHORT ВХОД <button class="chip" data-add="short">+ условие</button></div>
            <div class="rules" id="bt-short"></div>
            <span class="lbl">ИЗХОД И РИСК</span>
            <div class="form-grid3" style="margin-top:6px">
              <div class="field"><label>ATR период</label><input type="number" id="bt-atr" min="2" max="200" /></div>
              <div class="field"><label>SL × ATR</label><input type="number" id="bt-sl" step="0.1" min="0.1" /></div>
              <div class="field"><label>TP R:R</label><input type="number" id="bt-tp" step="0.1" min="0.2" /></div>
              <div class="field"><label>Риск %</label><input type="number" id="bt-risk" step="0.05" min="0.05" /></div>
              <div class="field"><label>Разходи (R)</label><input type="number" id="bt-cost" step="0.01" min="0" /></div>
              <div class="field"><label>&nbsp;</label><label class="switch"><input type="checkbox" id="bt-opp" /><i></i>изход при обратен</label></div>
            </div>
          </section>
          <section class="panel"><header class="panel-head"><span class="idx">DATA</span><h2>ДАННИ</h2></header>${dataSourceForm("bt")}
            <div class="row-flex" style="margin-top:12px"><button class="btn primary" id="bt-run">⟲ BACKTEST</button><button class="btn ok" id="bt-save">⚙ ЗАПАЗИ КАТО БОТ</button></div>
          </section>
        </div>
        <div class="stack" id="bt-results"><section class="panel"><div class="empty-big"><b>НЯМА РЕЗУЛТАТ</b>Избери данни и натисни BACKTEST.</div></section></div>
      </div>`;
    this.src = wireDataSource(el, "bt", () => {});
    $("#bt-tpl", el).addEventListener("change", (e) => {
      if (e.target.value === "") return;
      this.draft = structuredClone(T().templates[+e.target.value]);
      this.fill(el);
    });
    $$("[data-add]", el).forEach((b) =>
      b.addEventListener("click", () => {
        this.read(el);
        this.draft[b.dataset.add].push({ left: "close", op: ">", right: "ema:50" });
        this.fill(el);
      }),
    );
    $("#bt-run", el).addEventListener("click", (e) => this.run(el, e.currentTarget));
    $("#bt-save", el).addEventListener("click", (e) => this.save(el, e.currentTarget));
    this.fill(el);
  },
  refresh(el) {
    this.src.refill();
  },
  load(strategy) {
    this.draft = structuredClone(strategy);
    if (this.el) this.fill(this.el);
  },
  ruleRows(side) {
    return this.draft[side]
      .map(
        (r, i) => `<div class="rule" data-side="${side}" data-i="${i}">
          <input list="ind-list" aria-label="Индикатор" data-k="left" value="${esc(r.left)}" />
          <select data-k="op">${Object.entries(OPS).map(([k, v]) => `<option value="${k}" ${k === r.op ? "selected" : ""}>${v}</option>`).join("")}</select>
          <input list="ind-list" aria-label="Сравни със стойност или индикатор" data-k="right" value="${esc(r.right)}" />
          <button title="Премахни" data-del>✕</button></div>`,
      )
      .join("") || `<div class="note">Няма условия — тази посока не се търгува.</div>`;
  },
  fill(el) {
    this.el = el;
    const d = this.draft;
    $("#bt-name", el).value = d.name;
    $("#bt-desc", el).value = d.description || "";
    $("#bt-long", el).innerHTML = this.ruleRows("long");
    $("#bt-short", el).innerHTML = this.ruleRows("short");
    $("#bt-atr", el).value = d.atrPeriod;
    $("#bt-sl", el).value = d.slAtr;
    $("#bt-tp", el).value = d.tpRR;
    $("#bt-risk", el).value = d.riskPct;
    $("#bt-cost", el).value = d.costR;
    $("#bt-opp", el).checked = d.exitOnOpposite;
    $$("[data-del]", el).forEach((b) =>
      b.addEventListener("click", () => {
        this.read(el);
        const row = b.closest(".rule");
        this.draft[row.dataset.side].splice(+row.dataset.i, 1);
        this.fill(el);
      }),
    );
  },
  read(el) {
    const d = this.draft;
    d.name = $("#bt-name", el).value.trim() || "Моята стратегия";
    d.description = $("#bt-desc", el).value.trim();
    for (const side of ["long", "short"]) {
      d[side] = $$(`.rule[data-side="${side}"]`, el).map((row) => ({
        left: $('[data-k="left"]', row).value.trim(),
        op: $('[data-k="op"]', row).value,
        right: $('[data-k="right"]', row).value.trim(),
      }));
    }
    d.atrPeriod = +$("#bt-atr", el).value;
    d.slAtr = +$("#bt-sl", el).value;
    d.tpRR = +$("#bt-tp", el).value;
    d.riskPct = +$("#bt-risk", el).value;
    d.costR = +$("#bt-cost", el).value;
    d.exitOnOpposite = $("#bt-opp", el).checked;
    return d;
  },
  async run(el, btn) {
    if (!this.src.value) return toast("Зареди данни (Binance, CSV или synthetic).", "error");
    this.read(el);
    this.result = await withBusy(btn, () => api("/backtest", { method: "POST", body: { datasetId: this.src.value, strategy: this.draft } }));
    this.renderResult(el);
  },
  async save(el, btn) {
    this.read(el);
    const lastBacktest = this.result && this.result.strategy.name === this.draft.name ? { ...this.result.stats, dataset: this.result.dataset.name, at: Date.now() } : null;
    await withBusy(btn, () => api("/strategies", { method: "POST", body: { strategy: this.draft, lastBacktest } }));
    toast(`„${this.draft.name}“ е запазен в Trading Bots (изключен).`, "ok");
  },
  renderResult(el) {
    const { stats: s, trades, curve, warning, dataset } = this.result;
    $("#bt-results", el).innerHTML = `
      <div class="kpis">
        <div class="kpi"><span>Нетен резултат</span><b class="${fmt.cls(s.netPct)}">${fmt.signed(s.netPct)}%</b><small>buy & hold ${fmt.signed(s.buyAndHoldPct)}%</small></div>
        <div class="kpi"><span>Сделки</span><b>${s.trades}</b><small>${s.longs} long · ${s.shorts} short</small></div>
        <div class="kpi"><span>Win rate</span><b>${fmt.pct(s.winRate)}</b><small>ср. ${s.avgBars} свещи</small></div>
        <div class="kpi"><span>Profit factor</span><b class="${s.profitFactor >= 1 ? "pos" : "neg"}">${s.profitFactor ?? "∞"}</b><small>очакване ${fmt.signed(s.expectancyR, 3)}R</small></div>
        <div class="kpi"><span>Max drawdown</span><b class="neg">${fmt.pct(s.maxDrawdownPct, 2)}</b><small>${s.years} г. данни</small></div>
      </div>
      ${warning ? `<div class="dc-warning">${esc(warning)}</div>` : ""}
      <section class="panel"><header class="panel-head"><span class="idx">EQ</span><h2>EQUITY CURVE · ${esc(dataset.name)}</h2></header><canvas id="bt-curve" class="chart chart-h260"></canvas></section>
      <section class="panel"><header class="panel-head"><span class="idx">LOG</span><h2>СДЕЛКИ (последни ${Math.min(trades.length, 150)})</h2></header>
        <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Вход</th><th>Посока</th><th class="num">Вход</th><th class="num">Изход</th><th class="num">R</th><th class="num">%</th><th>Причина</th></tr></thead><tbody>
        ${trades.slice(-150).reverse().map((t) => `<tr><td class="muted">${fmt.dt(t.entryTime)}</td><td><span class="tag ${t.side}">${t.side}</span></td><td class="num">${t.entry}</td><td class="num">${t.exit}</td><td class="num ${fmt.cls(t.r)}">${fmt.signed(t.r)}</td><td class="num ${fmt.cls(t.pnlPct)}">${fmt.signed(t.pnlPct)}</td><td class="muted">${esc(t.reason)}</td></tr>`).join("")}
        </tbody></table></div>${DISCLAIMER}</section>`;
    lineChart($("#bt-curve", el), [{ points: curve.map((p) => ({ x: p.t, y: p.equity })), color: "var(--s1)", fill: true }], { baseline: 1000, yFormat: (v) => fmt.num(((v - 1000) / 10), 0) + "%", xFormat: fmt.date });
  },
};

// ═══════════════════ TRADING BOTS ═══════════════════════

function rulesText(conds) {
  return conds.length ? conds.map((c) => `${c.left} ${OPS[c.op]} ${c.right}`).join(" И ") : "—";
}

function alertTemplate(strategy, action = "buy") {
  return JSON.stringify(
    { secret: T().config.webhookSecret, symbol: "{{ticker}}", action, price: "{{close}}", sl: "<stop loss>", tp: "<take profit>", strategy: strategy || "<име на бота>", timeframe: "{{interval}}" },
    null,
    2,
  );
}

const bots = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>TradingView сигнали</h1><p>Запазените стратегии. Включен бот приема сигнали от TradingView (полето <code>strategy</code> трябва да съвпада с името) и ги пуска през риск мениджъра към paper акаунта.</p></div>
        <div class="actions"><a class="btn primary" href="#/backtest">⊕ НОВА СТРАТЕГИЯ</a></div></div>
      <div id="bots-list" class="grid g2"></div>${DISCLAIMER}`;
    $("#bots-list", el).addEventListener("click", async (e) => {
      const card = e.target.closest("[data-id]");
      if (!card) return;
      const s = T().strategies.find((x) => x.id === card.dataset.id);
      if (e.target.matches("[data-act=edit]")) {
        backtest.load(s);
        location.hash = "#/backtest";
      } else if (e.target.matches("[data-act=del]")) {
        if (confirm(`Изтриване на „${s.name}“?`)) await api(`/strategies/${s.id}`, { method: "DELETE" });
      } else if (e.target.matches("[data-act=copy]")) {
        copyText(alertTemplate(s.name, e.target.dataset.side), "Шаблонът за alert е копиран");
      }
    });
    $("#bots-list", el).addEventListener("change", async (e) => {
      if (!e.target.matches("[data-act=toggle]")) return;
      const id = e.target.closest("[data-id]").dataset.id;
      const s = T().strategies.find((x) => x.id === id);
      if (e.target.checked && !confirm(`Включване на „${s.name}“?\n\nБотът ще приема TradingView сигнали и ще ги изпълнява в ${T().config.mode === "paper" ? "PAPER (симулиран)" : "SIGNALS (само известия)"} режим след проверка от риск мениджъра.`)) {
        e.target.checked = false;
        return;
      }
      await api(`/strategies/${id}`, { method: "PATCH", body: { enabled: e.target.checked } }).catch((err) => toast(err.message, "error"));
    });
  },
  refresh(el) {
    const list = T().strategies;
    const perf = T().stats.byStrategy || {};
    $("#bots-list", el).innerHTML = list.length
      ? list
          .map((s) => {
            const p = perf[s.name];
            const b = s.lastBacktest;
            return `<section class="panel" data-id="${s.id}">
            <header class="panel-head"><span class="idx">${s.enabled ? "ON" : "OFF"}</span><h2>${esc(s.name)}</h2>
              <label class="switch"><input type="checkbox" data-act="toggle" ${s.enabled ? "checked" : ""}/><i></i></label></header>
            <p class="note" style="margin:0 0 8px">${esc(s.description || "")}</p>
            <div class="note"><b class="pos">LONG:</b> ${esc(rulesText(s.long))}</div>
            <div class="note"><b class="neg">SHORT:</b> ${esc(rulesText(s.short))}</div>
            <div class="note">Изход: SL ${s.slAtr}×ATR(${s.atrPeriod}) · TP ${s.tpRR}R · риск в теста ${s.riskPct}%</div>
            <div class="econ" style="grid-template-columns:repeat(3,1fr)">
              <div><span>Backtest</span><b class="${b ? fmt.cls(b.netPct) : ""}">${b ? fmt.signed(b.netPct) + "%" : "—"}</b></div>
              <div><span>PF · сделки</span><b>${b ? `${b.profitFactor ?? "∞"} · ${b.trades}` : "—"}</b></div>
              <div><span>Paper P/L</span><b class="${p ? fmt.cls(p.pnl) : ""}">${p ? money(p.pnl) : "—"}</b></div>
            </div>
            ${b ? `<div class="note" style="margin-top:6px">Тестван върху ${esc(b.dataset || "")} · DD ${b.maxDrawdownPct}%</div>` : ""}
            <div class="row-flex" style="margin-top:10px">
              <button class="chip" data-act="copy" data-side="buy">⧉ ALERT BUY</button><button class="chip" data-act="copy" data-side="sell">⧉ ALERT SELL</button><button class="chip" data-act="copy" data-side="close">⧉ ALERT CLOSE</button>
              <button class="chip" data-act="edit">✎ РЕДАКТИРАЙ</button><button class="chip" data-act="del">✕</button>
            </div></section>`;
          })
          .join("")
      : `<section class="panel span2"><div class="empty-big"><b>НЯМА БОТОВЕ</b>Създай стратегия в Backtesting и я запази като бот.</div></section>`;
  },
};

// ═══════════════════ RISK MANAGER ═══════════════════════

const risk = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Риск и правила</h1><p>Всяка поръчка — от TradingView, ръчна или предложена от AI — минава през тези проверки. AI не може да ги заобиколи. Без stop loss няма сделка.</p></div>
        <div class="actions"><button class="btn danger" id="rk-halt">■ СПРИ ТЪРГОВИЯТА</button></div></div>
      <div class="kpis" id="rk-kpis"></div>
      <div class="grid g3">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">LIMITS</span><h2>ЛИМИТИ ЗА ДНЕС</h2></header><div id="rk-meters"></div></section>
          <section class="panel" id="rk-prop-panel" hidden><header class="panel-head"><span class="idx">PROP</span><h2 id="rk-prop-title">PROP CHALLENGE</h2><button class="chip" id="rk-prop-reset" title="Нов challenge: нулира историята на дните и най-високия EOD баланс">⟲ НОВ CHALLENGE</button></header><div id="rk-prop"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">SIZE</span><h2>РАЗМЕР НА ПОЗИЦИЯ</h2></header>
            <div class="form-grid">
              <div class="field"><label>Символ</label><select id="ps-sym"></select></div>
              <div class="field"><label>Риск %</label><input id="ps-risk" type="number" step="0.05" /></div>
              <div class="field"><label>Вход</label><input id="ps-entry" type="number" step="any" /></div>
              <div class="field"><label>Stop loss</label><input id="ps-sl" type="number" step="any" /></div>
            </div>
            <button class="btn small" id="ps-calc" style="margin-top:8px">ИЗЧИСЛИ</button>
            <div id="ps-out" class="note" style="margin-top:8px"></div>
          </section>
          <section class="panel"><header class="panel-head"><span class="idx">PAPER</span><h2>РЪЧНА PAPER ПОРЪЧКА</h2></header>
            <div class="form-grid">
              <div class="field"><label>Символ</label><select id="mo-sym"></select></div>
              <div class="field"><label>Посока</label><select id="mo-side"><option value="buy">BUY</option><option value="sell">SELL</option></select></div>
              <div class="field"><label>Цена</label><input id="mo-price" type="number" step="any" /></div>
              <div class="field"><label>Stop loss</label><input id="mo-sl" type="number" step="any" /></div>
              <div class="field"><label>Take profit</label><input id="mo-tp" type="number" step="any" /></div>
              <div class="field"><label>Стратегия</label><input id="mo-strat" placeholder="по желание" /></div>
            </div>
            <button class="btn primary small" id="mo-send" style="margin-top:8px">ИЗПРАТИ ПРЕЗ RISK ENGINE</button>
            <div id="mo-out"></div>
          </section>
        </div>
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">CFG</span><h2>ПРАВИЛА</h2></header>
            <div class="form-grid">
              <div class="field full"><label>Prop Firm Mode / профил</label><select id="cf-preset"></select></div>
              <div class="field"><label>Режим</label><select id="cf-mode"><option value="paper">PAPER · симулирано изпълнение</option><option value="signals">SIGNALS · само известия</option><option value="mt5demo">MT5 DEMO · изпълнение в MetaTrader 5</option></select></div>
              <div class="field"><label>Начален баланс</label><input id="cf-start" type="number" step="100" /></div>
              <div class="field"><label>Риск на сделка %</label><input id="cf-risk" type="number" step="0.05" /></div>
              <div class="field"><label>Макс. дневна загуба %</label><input id="cf-daily" type="number" step="0.1" /></div>
              <div class="field"><label>Макс. drawdown %</label><input id="cf-dd" type="number" step="0.1" /></div>
              <div class="field"><label>Макс. позиции</label><input id="cf-maxpos" type="number" step="1" /></div>
              <div class="field"><label>Макс. лотове</label><input id="cf-maxlots" type="number" step="0.01" /></div>
              <div class="field"><label>Мин. reward:risk</label><input id="cf-rr" type="number" step="0.1" /></div>
              <div class="field"><label>Портфейлен риск %</label><input id="cf-port" type="number" step="0.1" title="Общ риск до всички стопове + новата сделка" /></div>
              <div class="field"><label>Макс. в една валута</label><input id="cf-ccy" type="number" step="1" title="Позиции, които натискат една валута в една посока" /></div>
              <div class="field"><label>Новини ± мин. (0 = изкл.)</label><input id="cf-news" type="number" step="5" /></div>
              <div class="field"><label>Сесия от</label><input id="cf-s1" type="time" /></div>
              <div class="field"><label>Сесия до</label><input id="cf-s2" type="time" /></div>
              <div class="field full"><label>Разрешени символи</label><div id="cf-syms" class="row-flex" style="flex-wrap:wrap;gap:4px"></div></div>
              <label class="switch full"><input type="checkbox" id="cf-onesym" /><i></i>Само една позиция на символ</label>
              <label class="switch full"><input type="checkbox" id="cf-known" /><i></i>Само сигнали от запазени ботове</label>
              <label class="switch full"><input type="checkbox" id="cf-weekend" /><i></i>Търговия през уикенда (крипто)</label>
              <label class="switch full"><input type="checkbox" id="cf-ai" /><i></i>AI преглед на сигналите (само вето)</label>
            </div>
            <div class="row-flex" style="margin-top:10px"><button class="btn primary" id="cf-save">ЗАПАЗИ ПРАВИЛАТА</button></div>
            <p class="note">Prop профилите оставят буфер под твърдите лимити на фирмата. Провери точните правила на своята.</p>
          </section>
        </div>
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">HOOK</span><h2>TRADINGVIEW WEBHOOK</h2></header>
            <div class="lbl">URL (през тунел)</div>
            <div class="code" id="wh-url"></div>
            <div class="lbl">Alert съобщение (JSON)</div>
            <div class="code" id="wh-json"></div>
            <div class="row-flex"><button class="chip" id="wh-copy">⧉ КОПИРАЙ JSON</button><button class="chip" id="wh-rotate">⟲ НОВ SECRET</button></div>
            <details style="margin-top:8px"><summary class="note" style="cursor:pointer;color:var(--lc)">Как да го свържа?</summary>
              <ol class="note" style="padding-left:18px">
                <li>TradingView изисква публичен адрес. Пусни тунел: <code>cloudflared tunnel --url http://localhost:7777</code></li>
                <li>URL = адресът от тунела + <code>/api/webhook/tradingview</code></li>
                <li>В alert-а: Notifications → Webhook URL; Message = JSON-ът отгоре (замени SL/TP с числа или плейсхолдъри от стратегията).</li>
                <li>Отвън се вижда <b>само</b> webhook-ът — таблото остава достъпно само от този компютър.</li>
              </ol></details>
          </section>
          <section class="panel grow"><header class="panel-head"><span class="idx">POS</span><h2>ОТВОРЕНИ ПОЗИЦИИ</h2></header><div id="rk-pos"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">SIG</span><h2>ПОСЛЕДНИ СИГНАЛИ</h2></header><div id="rk-sig" class="list" style="max-height:380px;overflow:auto"></div></section>
        </div>
      </div>
      <div class="row-flex" style="margin-top:14px;justify-content:flex-end"><button class="btn ghost small" id="rk-reset" style="flex:none">⟲ НУЛИРАЙ PAPER АКАУНТА</button></div>`;

    const cfg = T().config;
    const symOpts = T().symbols.map((s) => `<option>${s}</option>`).join("");
    $("#ps-sym", el).innerHTML = symOpts;
    $("#mo-sym", el).innerHTML = symOpts;
    $("#ps-risk", el).value = cfg.riskPerTradePct;
    this.fillConfig(el);

    $("#rk-halt", el).addEventListener("click", async (e) => {
      const halted = !T().config.halted;
      if (halted || confirm("Възобновяване на търговията?")) await withBusy(e.currentTarget, () => api("/trading/config", { method: "PUT", body: { halted } }));
    });
    $("#cf-preset", el).addEventListener("change", async (e) => {
      if (e.target.value === "custom") return;
      await api("/trading/config", { method: "PUT", body: { preset: e.target.value } });
      this.fillConfig(el);
      toast(`Профил: ${T().presets[e.target.value].label}${T().presets[e.target.value].hint ? ` — ${T().presets[e.target.value].hint}` : ""}`, "ok");
    });
    $("#rk-prop-reset", el).addEventListener("click", async (e) => {
      if (!confirm("Започваш нов challenge?\n\nNEXORA забравя историята на дните и най-високия баланс в края на деня. Направи го, когато акаунтът е нов (или след нулиране във фирмата).")) return;
      await withBusy(e.currentTarget, () => api("/trading/prop/reset", { method: "POST" }));
      toast("Prop проследяването започва отначало.", "ok");
    });
    $("#cf-save", el).addEventListener("click", (e) => withBusy(e.currentTarget, () => this.saveConfig(el)));
    $("#ps-calc", el).addEventListener("click", async () => {
      const r = await api("/trading/size", { method: "POST", body: { symbol: $("#ps-sym", el).value, entry: $("#ps-entry", el).value, stopLoss: $("#ps-sl", el).value, riskPct: $("#ps-risk", el).value } }).catch((err) => toast(err.message, "error"));
      if (!r) return;
      $("#ps-out", el).innerHTML = r.vpp == null ? `<span class="warnc">Няма курс за конвертиране към ${cur()}. Изпрати цена за двойката чрез webhook (action: "price").</span>` : `<b class="pos" style="font-size:18px">${r.lots} лота</b><br>риск ${money(r.riskAmount)} · реален риск при ${r.lots} лота: ${money(r.riskAtLots)} · разстояние ${fmt.num(r.distance, 5)}`;
    });
    $("#mo-send", el).addEventListener("click", async (e) => {
      const body = { symbol: $("#mo-sym", el).value, action: $("#mo-side", el).value, price: $("#mo-price", el).value, sl: $("#mo-sl", el).value, tp: $("#mo-tp", el).value, strategy: $("#mo-strat", el).value || undefined };
      const r = await withBusy(e.currentTarget, () => api("/trading/signal", { method: "POST", body }));
      $("#mo-out", el).innerHTML = `<div style="margin-top:8px"><span class="tag ${r.status}">${STATUS_BG[r.status] || r.status}</span> ${r.lots ? `${r.lots} лота` : ""}</div>${checksHtml(r.checks)}`;
    });
    $("#wh-copy", el).addEventListener("click", () => copyText(alertTemplate(""), "JSON шаблонът е копиран"));
    $("#wh-rotate", el).addEventListener("click", async () => {
      if (!confirm("Нов secret? Старите alert-и в TradingView спират да работят, докато не ги обновиш.")) return;
      const { webhookSecret } = await api("/trading/rotate-secret", { method: "POST" });
      T().config.webhookSecret = webhookSecret;
      this.refresh(el);
    });
    $("#rk-reset", el).addEventListener("click", async () => {
      if (confirm(`Нулиране на paper акаунта? Всички позиции и сделки от дневника ще бъдат изтрити и балансът става ${money(T().config.startingBalance)}.`)) await api("/trading/reset", { method: "POST" });
    });
    $("#rk-pos", el).addEventListener("click", async (e) => {
      const row = e.target.closest("[data-pos]");
      if (!row) return;
      if (row.dataset.venue === "mt5") {
        if (e.target.matches("[data-act=close]") && confirm("Затваряне на позицията в MT5?")) await api(`/mt5/close/${row.dataset.pos}`, { method: "POST" }).catch((err) => toast(err.message, "error"));
        return;
      }
      const price = $("input", row).value;
      if (e.target.matches("[data-act=close]")) {
        if (confirm("Затваряне на позицията" + (price ? ` на ${price}?` : " на последната цена?"))) await api(`/trading/positions/${row.dataset.pos}/close`, { method: "POST", body: { price: Number(price) || undefined } }).catch((err) => toast(err.message, "error"));
      } else if (e.target.matches("[data-act=price]")) {
        if (!price) return toast("Въведи цена.", "error");
        await api("/trading/price", { method: "POST", body: { symbol: row.dataset.sym, price: Number(price) } });
      }
    });
  },
  renderProp(el, a) {
    const p = a.prop;
    $("#rk-prop-panel", el).hidden = !p;
    if (!p) return;
    $("#rk-prop-title", el).textContent = p.firm.toUpperCase();
    const m = (x) => money(x);
    const pct = (used, lim) => Math.max(0, Math.min(100, lim > 0 ? (used / lim) * 100 : 0));
    const bar = (v, bad) => `<div class="bar ${bad ? "bad" : ""}"><i style="width:${v.toFixed(1)}%"></i></div>`;
    const dUse = pct(p.daily.used + a.openRisk, p.daily.limit), tUse = pct(p.total.used + a.openRisk, p.total.limit);
    const maxAbs = Math.max(1, ...p.days.map((d) => Math.abs(d.pnl)));
    $("#rk-prop", el).innerHTML = `<div class="prop-grid">
      ${p.target ? `<div class="prop-card"><span class="note">Цел на печалбата</span><b class="${p.target.reached ? "pos" : ""}">${m(p.target.profit)} / ${m(p.target.amount)}</b>${bar(p.target.pct)}<small class="note">${p.target.reached ? "постигната — нови входове са спрени" : `${p.target.pct}% · остават ${m(p.target.amount - p.target.profit)}`}</small></div>` : ""}
      <div class="prop-card"><span class="note">Дневна загуба (с отворения риск)</span><b class="${dUse >= 70 ? "warnc" : ""}">${m(p.daily.used + a.openRisk)} / ${m(p.daily.limit)}</b>${bar(dUse, dUse >= 70)}<small class="note">NEXORA спира под ${m(p.daily.nexoraFloor)}${p.daily.firmFloor != null ? ` · ${esc(p.firm)} нарушение под ${m(p.daily.firmFloor)}` : ""}${p.dayTz ? ` · денят по ${esc(p.dayTz)}` : ""}</small></div>
      <div class="prop-card"><span class="note">Максимална загуба${p.drawdown === "eodTrailing" ? " (EOD trailing)" : ""}</span><b class="${tUse >= 70 ? "warnc" : ""}">${m(p.total.used + a.openRisk)} / ${m(p.total.limit)}</b>${bar(tUse, tUse >= 70)}<small class="note">${p.drawdown === "eodTrailing" ? `спрямо най-високия EOD баланс ${m(p.highEod)} · ` : ""}NEXORA спира под ${m(p.total.nexoraFloor)}${p.total.firmFloor != null ? ` · ${esc(p.firm)} под ${m(p.total.firmFloor)}` : ""}</small></div>
      ${p.consistency ? `<div class="prop-card"><span class="note">Консистентност (най-добър ден ≤ ${p.consistency.maxPct}%)</span><b class="${p.consistency.ok ? "pos" : "warnc"}">${p.consistency.ratioPct == null ? "—" : `${p.consistency.ratioPct}%`}</b><small class="note">най-добър ден ${m(p.consistency.bestDay)} · днес ${m(p.consistency.todayClosed)} от таван ${m(p.consistency.dayCap)}</small></div>` : ""}
    </div>
    <div class="prop-days" title="Затворен резултат по дни">${p.days.map((d) => `<span class="${d.pnl < 0 ? "neg" : ""} ${d.today ? "today" : ""}" style="height:${Math.max(3, (Math.abs(d.pnl) / maxAbs) * 100)}%" title="${esc(d.day)}: ${m(d.pnl)}"></span>`).join("")}</div>
    <p class="note">Лимитите на NEXORA са по-строги от тези на ${esc(p.firm)}, за да остане резерв за приплъзване и комисионни. Провери точните правила в акаунта си във фирмата.</p>`;
  },
  fillConfig(el) {
    const c = T().config;
    $("#cf-preset", el).innerHTML = Object.entries(T().presets).map(([k, p]) => `<option value="${k}" ${k === c.preset ? "selected" : ""}>${esc(p.label)}</option>`).join("");
    const set = (id, v) => ($(id, el).value = v);
    set("#cf-mode", c.mode); set("#cf-start", c.startingBalance); set("#cf-risk", c.riskPerTradePct); set("#cf-daily", c.maxDailyLossPct);
    set("#cf-dd", c.maxTotalDrawdownPct); set("#cf-maxpos", c.maxOpenPositions); set("#cf-maxlots", c.maxLotsPerTrade); set("#cf-rr", c.minRewardRisk);
    set("#cf-port", c.maxPortfolioRiskPct ?? 2); set("#cf-ccy", c.maxSameCurrency ?? 2); set("#cf-news", c.newsBlackoutMin ?? 30);
    set("#cf-s1", c.sessionStart); set("#cf-s2", c.sessionEnd);
    $("#cf-onesym", el).checked = c.oneTradePerSymbol;
    $("#cf-known", el).checked = c.onlyKnownStrategies;
    $("#cf-weekend", el).checked = c.weekendTrading;
    $("#cf-ai", el).checked = c.aiReview;
    $("#cf-syms", el).innerHTML = T().symbols.map((s) => `<button type="button" class="chip ${c.allowedSymbols.includes(s) ? "on" : ""}" data-sym="${s}">${s}</button>`).join("");
    $$("#cf-syms .chip", el).forEach((b) => b.addEventListener("click", () => b.classList.toggle("on")));
  },
  async saveConfig(el) {
    const v = (id) => Number($(id, el).value);
    const body = {
      preset: "custom",
      mode: $("#cf-mode", el).value,
      startingBalance: v("#cf-start"),
      riskPerTradePct: v("#cf-risk"),
      maxDailyLossPct: v("#cf-daily"),
      maxTotalDrawdownPct: v("#cf-dd"),
      maxOpenPositions: v("#cf-maxpos"),
      maxLotsPerTrade: v("#cf-maxlots"),
      minRewardRisk: v("#cf-rr"),
      maxPortfolioRiskPct: v("#cf-port"),
      maxSameCurrency: v("#cf-ccy"),
      newsBlackoutMin: v("#cf-news"),
      sessionStart: $("#cf-s1", el).value,
      sessionEnd: $("#cf-s2", el).value,
      allowedSymbols: $$("#cf-syms .chip.on", el).map((b) => b.dataset.sym),
      oneTradePerSymbol: $("#cf-onesym", el).checked,
      onlyKnownStrategies: $("#cf-known", el).checked,
      weekendTrading: $("#cf-weekend", el).checked,
      aiReview: $("#cf-ai", el).checked,
    };
    const saved = await api("/trading/config", { method: "PUT", body });
    T().config = saved;
    this.fillConfig(el);
    toast("Правилата са запазени.", "ok");
  },
  refresh(el) {
    const a = T().account;
    const c = T().config;
    const halt = $("#rk-halt", el);
    halt.textContent = c.halted ? "▶ ВЪЗОБНОВИ ТЪРГОВИЯТА" : "■ СПРИ ТЪРГОВИЯТА";
    halt.className = `btn ${c.halted ? "ok" : "danger"}`;
    $("#rk-kpis", el).innerHTML = `
      <div class="kpi"><span>Статус</span><b class="${c.halted ? "neg" : "pos"}">${c.halted ? "СПРЯНА" : { paper: "PAPER", signals: "SIGNALS", mt5demo: "MT5 DEMO" }[c.mode]}</b><small>${esc(T().presets[c.preset]?.label || "собствени")}</small></div>
      <div class="kpi"><span>Equity</span><b>${money(a.equity)}</b><small>баланс ${money(a.balance)}</small></div>
      <div class="kpi"><span>Днес</span><b class="${fmt.cls(a.todayPnl)}">${money(a.todayPnl)}</b><small>от старт на деня ${money(a.dayStartBalance)}</small></div>
      <div class="kpi"><span>Отворен риск</span><b class="warnc">${money(a.openRisk)}</b><small>${a.positions.length} / ${c.maxOpenPositions} позиции</small></div>
      <div class="kpi"><span>Риск на сделка</span><b>${c.riskPerTradePct}%</b><small>≈ ${money((a.balance * c.riskPerTradePct) / 100)}</small></div>`;
    $("#rk-meters", el).innerHTML =
      meter("Дневна загуба (с отворения риск)", a.dailyLoss + a.openRisk, a.dailyLimit, cur()) +
      meter("Общ drawdown (с отворения риск)", a.totalLoss + a.openRisk, a.ddLimit, cur()) +
      meter("Позиции", a.positions.length, c.maxOpenPositions);
    this.renderProp(el, a);
    $("#wh-url", el).textContent = `https://<твоят-тунел>/api/webhook/tradingview\n(локално: ${location.origin}/api/webhook/tradingview)`;
    $("#wh-json", el).textContent = alertTemplate("");
    const typing = (box) => box.contains(document.activeElement) && document.activeElement.tagName === "INPUT";
    if (!typing($("#rk-pos", el))) $("#rk-pos", el).innerHTML = a.positions.length
      ? `<div class="list">${a.positions
          .map((p) => `<div class="item" data-pos="${p.id}" data-sym="${p.symbol}" data-venue="${p.venue || "paper"}"><div class="head"><b>${p.symbol} <span class="tag ${p.side}">${p.side}</span> ${p.lots} лота ${p.venue === "mt5" ? '<span class="tag test">MT5</span>' : ""}</b><b class="${fmt.cls(p.pnl)}">${money(p.pnl)}</b></div>
            <div class="sub">вход ${p.entry} · сега ${p.price} · SL ${p.sl ?? '<span class="neg">няма</span>'} · TP ${p.tp ?? "—"} · риск ${money(p.risk)} · ${esc(p.strategy || p.source)}</div>
            <div class="row-flex" style="margin-top:6px">${p.venue === "mt5" ? `<span class="note">#${p.ticket}</span>` : `<input type="number" step="any" placeholder="цена" /><button class="chip" data-act="price">ОБНОВИ ЦЕНА</button>`}<button class="chip" data-act="close">ЗАТВОРИ</button></div></div>`)
          .join("")}</div>`
      : `<div class="note">Няма отворени позиции.</div>`;
    $("#rk-sig", el).innerHTML = T().signals.length
      ? T().signals.slice(0, 25).map(signalItem).join("")
      : `<div class="note">Още няма сигнали. Изпрати ръчна поръчка или свържи TradingView.</div>`;
  },
};

function checksHtml(checks = []) {
  return checks.length ? `<div class="checks">${checks.map((c) => `<div><b class="${c.ok ? "y" : "n"}">${c.ok ? "✓" : "✕"}</b><b>${esc(c.name)}</b><span>${esc(c.detail)}</span></div>`).join("")}</div>` : "";
}

export function signalItem(s) {
  return `<div class="item"><div class="head"><b>${s.side ? `<span class="tag ${s.side}">${s.side}</span>` : esc(s.action)} ${esc(s.symbol)} @ ${s.price ?? "—"}</b><span class="tag ${s.status}">${STATUS_BG[s.status] || s.status}</span></div>
    <div class="sub">${fmt.dt(s.ts)} · ${esc(s.source)} ${s.strategy ? "· " + esc(s.strategy) : ""} ${s.lots ? `· ${s.lots} лота` : ""} ${s.sl ? `· SL ${s.sl}` : ""} ${s.tp ? `· TP ${s.tp}` : ""}</div>
    ${s.review ? `<div class="sub">AI: <b class="${s.review.verdict === "veto" ? "neg" : "pos"}">${s.review.verdict}</b> (${s.review.confidence}) — ${esc(s.review.reasoning)}</div>` : ""}
    ${s.checks?.length ? `<details><summary>проверки</summary>${checksHtml(s.checks)}</details>` : s.note ? `<div class="sub">${esc(s.note)}</div>` : ""}</div>`;
}

// ═══════════════════ JOURNAL ═══════════════════════

const journal = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Дневник</h1><p>Всяка затворена сделка се записва автоматично. Добави бележки и тагове (напр. „revenge“, „FOMO“, „по план“) — AI ги използва, за да намира повтарящи се грешки.</p></div>
        <div class="actions"><button class="btn primary" id="jr-ai">◉ AI АНАЛИЗ НА ДНЕВНИКА</button><button class="btn ghost" id="jr-csv">⇩ CSV</button></div></div>
      <div class="kpis" id="jr-kpis"></div>
      <div class="grid g-side-r">
        <section class="panel"><header class="panel-head"><span class="idx">EQ</span><h2>EQUITY</h2></header><canvas id="jr-curve" class="chart chart-h260"></canvas></section>
        <section class="panel"><header class="panel-head"><span class="idx">BY</span><h2>ПО СИМВОЛ / СТРАТЕГИЯ</h2></header><div id="jr-by"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">LOG</span><h2>СДЕЛКИ</h2></header><div class="tbl-wrap" style="max-height:none" id="jr-trades"></div></section>${DISCLAIMER}`;
    $("#jr-ai", el).addEventListener("click", () =>
      emit("assistant:ask", "Анализирай дневника ми за търговия (използвай trading_journal). Намери повтарящите се грешки и модели по символ, стратегия, час и тагове, и ми дай 3 конкретни правила, които да добавя."),
    );
    $("#jr-csv", el).addEventListener("click", () => {
      const rows = [["closedAt", "symbol", "side", "lots", "entry", "exit", "sl", "tp", "pnl", "r", "strategy", "reason", "tags", "notes"]];
      for (const t of T().trades) rows.push([new Date(t.closedAt).toISOString(), t.symbol, t.side, t.lots, t.entry, t.exit, t.sl, t.tp, t.pnl, t.r, t.strategy, t.reason, t.tags.join("|"), t.notes]);
      const csv = rows.map((r) => r.map((x) => `"${String(x ?? "").replace(/"/g, '""')}"`).join(",")).join("\n");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([csv], { type: "text/csv" }));
      a.download = `nexora-journal-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
    });
    $("#jr-trades", el).addEventListener("change", async (e) => {
      const row = e.target.closest("[data-t]");
      if (!row) return;
      const body = e.target.matches("[data-k=notes]") ? { notes: e.target.value } : { tags: e.target.value };
      await api(`/trading/trades/${row.dataset.t}`, { method: "PATCH", body }).then(() => toast("Записано", "ok")).catch((err) => toast(err.message, "error"));
    });
  },
  refresh(el) {
    const s = T().stats;
    $("#jr-kpis", el).innerHTML = `
      <div class="kpi"><span>Нетно</span><b class="${fmt.cls(s.netPnl)}">${money(s.netPnl)}</b><small>${s.trades} сделки</small></div>
      <div class="kpi"><span>Win rate</span><b>${fmt.pct(s.winRate)}</b><small>${s.wins} W · ${s.losses} L</small></div>
      <div class="kpi"><span>Profit factor</span><b>${s.profitFactor ?? "∞"}</b><small>ср. печалба ${money(s.avgWin)} · загуба ${money(s.avgLoss)}</small></div>
      <div class="kpi"><span>Очакване</span><b class="${fmt.cls(s.expectancy)}">${money(s.expectancy)}</b><small>средно ${fmt.signed(s.avgR)}R на сделка</small></div>
      <div class="kpi"><span>Max drawdown</span><b class="neg">${money(s.maxDrawdown)}</b><small>${fmt.pct(s.maxDrawdownPct, 2)} · серия загуби ${s.worstLosingStreak}</small></div>`;
    lineChart($("#jr-curve", el), [{ points: T().equityHistory.map((p, i) => ({ x: i, y: p.equity })), color: "var(--s1)", fill: true }], { baseline: T().config.startingBalance, yFormat: (v) => fmt.num(v, 0) });
    const table = (obj, title) =>
      `<div class="lbl" style="margin:6px 0 4px">${title}</div><table class="tbl"><tbody>${Object.entries(obj).map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v.trades}</td><td class="num">${fmt.pct((v.wins / v.trades) * 100, 0)}</td><td class="num ${fmt.cls(v.pnl)}">${money(v.pnl)}</td></tr>`).join("") || `<tr><td class="muted">—</td></tr>`}</tbody></table>`;
    $("#jr-by", el).innerHTML = table(s.bySymbol, "СИМВОЛИ") + table(s.byStrategy, "СТРАТЕГИИ");
    const box = $("#jr-trades", el);
    if (box.contains(document.activeElement) && document.activeElement.tagName === "INPUT") return; // don't wipe a note being typed
    box.innerHTML = T().trades.length
      ? `<table class="tbl"><thead><tr><th>Затворена</th><th>Символ</th><th>Посока</th><th class="num">Лотове</th><th class="num">Вход → изход</th><th class="num">P/L</th><th class="num">R</th><th>Стратегия</th><th>Причина</th><th>Тагове</th><th>Бележки</th></tr></thead><tbody>
        ${T().trades.map((t) => `<tr data-t="${t.id}"><td class="muted">${fmt.dt(t.closedAt)}</td><td>${t.symbol}</td><td><span class="tag ${t.side}">${t.side}</span></td><td class="num">${t.lots}</td><td class="num">${t.entry} → ${t.exit}</td><td class="num ${fmt.cls(t.pnl)}">${money(t.pnl)}</td><td class="num ${fmt.cls(t.r)}">${t.r ?? "—"}</td><td class="muted">${esc(t.strategy || "—")}</td><td class="muted">${esc(t.reason)}</td><td><input data-k="tags" value="${esc(t.tags.join(", "))}" placeholder="тагове" style="min-width:110px" /></td><td><input data-k="notes" value="${esc(t.notes)}" placeholder="бележка" style="min-width:180px" /></td></tr>`).join("")}
        </tbody></table>`
      : `<div class="empty-big"><b>ДНЕВНИКЪТ Е ПРАЗЕН</b>Сделките се записват автоматично при затваряне.</div>`;
  },
};

export const tradingViews = { market, backtest, bots, risk, journal };
export { reloadTrading };
