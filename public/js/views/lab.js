// Phase 2 screens: Strategy Lab (validation), Strategy Runner (forward test / deployments), Market Scanner, Economic Calendar.
import { $, $$, esc, fmt, api, withBusy, toast, lineChart } from "../ui.js";

const STATUS = {
  draft: ["чернова", ""],
  validated: ["валидирана", "ok"],
  rejected: ["отхвърлена", "err"],
  forward: ["forward тест", "test"],
  approved: ["одобрена", "ok"],
  retired: ["пенсионирана", ""],
};
const statusTag = (s) => `<span class="tag ${STATUS[s]?.[1] ?? ""}">${STATUS[s]?.[0] ?? esc(s)}</span>`;
const TFS = ["15m", "30m", "1h", "4h", "1d"];
const SAFETY = `<div class="disclaimer">⚠ Стратегиите търгуват само в PAPER или MT5 DEMO. Реалните сметки остават блокирани. Минал резултат не гарантира бъдещ — затова Lab тества върху данни, които оптимизацията не е виждала, и изисква forward тест.</div>`;

function statRow(label, s) {
  if (!s) return "";
  return `<tr><td>${label}</td><td class="num">${s.trades}</td><td class="num">${fmt.pct(s.winRate)}</td><td class="num">${s.profitFactor ?? "∞"}</td><td class="num ${fmt.cls(s.expectancyR)}">${fmt.signed(s.expectancyR, 3)}R</td><td class="num ${fmt.cls(s.totalR)}">${fmt.signed(s.totalR)}R</td><td class="num">${fmt.pct(s.maxDrawdownPct, 2)}</td><td class="num">${fmt.num(s.rPerYear)}R</td></tr>`;
}
const STAT_HEAD = `<tr><th></th><th>Сделки</th><th>Win %</th><th>PF</th><th>Очакв.</th><th>Общо</th><th>Max DD</th><th>R/год</th></tr>`;

/** A fixed target, or a trailing stop that lets the profit run. */
const exitLabel = (p) => (p.trailAtr ? `trailing ${p.trailAtr}×ATR` : `TP ${p.tpRR}R`);

function histogram(mc) {
  if (!mc?.histogram) return "";
  const { bins, lo, hi } = mc.histogram;
  const max = Math.max(...bins, 1);
  const zero = hi > lo ? ((0 - lo) / (hi - lo)) * 100 : -1;
  return `<div class="mc-hist">${bins.map((b, i) => `<i style="height:${(b / max) * 100}%" class="${lo + ((i + 0.5) / 20) * (hi - lo) < 0 ? "neg" : ""}"></i>`).join("")}${zero > 0 && zero < 100 ? `<em style="left:${zero}%"></em>` : ""}</div>
    <div class="row-flex note" style="justify-content:space-between"><span>${lo}%</span><span>възвръщаемост за периода · ${mc.runs} симулации</span><span>${hi}%</span></div>`;
}

function reportHtml(v) {
  if (!v) return `<p class="note">Още не е валидирана. Избери данни отляво и натисни ВАЛИДИРАЙ.</p>`;
  if (v.failures && !v.checks) return `<p class="warnc">${esc(v.failures.join("; "))}</p>`;
  const mc = v.monteCarlo;
  return `
    <div class="row-flex" style="justify-content:space-between;align-items:center">
      <div><b class="${v.passed ? "pos" : "neg"}" style="font-size:18px">${v.passed ? "✓ ВАЛИДИРАНА" : "✕ НЕ ПРЕМИНА"}</b>
        <div class="note">v${v.version ?? "?"} · ${esc(v.data)} · ${v.bars} свещи · ${fmt.date(v.from)} → ${fmt.date(v.to)} · OOS от ${fmt.date(v.split)}</div>
        ${v.costs ? `<div class="note">Разходи: ${v.costs.perSideBps} bp на вход и на изход + ${v.costs.carryBpsPerDay} bp на ден</div>` : ""}</div>
    </div>
    <div class="checks">${v.checks.map((c) => `<div><b class="${c.ok ? "y" : "n"}">${c.ok ? "✓" : "✕"}</b><b>${esc(c.name)}</b><span>${esc(c.value)} (нужно ${esc(c.need)})</span></div>`).join("")}</div>
    <div class="tbl-wrap" style="margin-top:10px"><table class="tbl">${STAT_HEAD}${statRow("Базова (всичко)", v.baseline)}${statRow("In-sample (70%)", v.inSample)}${statRow("Out-of-sample (30%)", v.outOfSample)}</table></div>
    <div class="lbl" style="margin-top:10px">Out-of-sample крива</div>
    <canvas class="lab-curve" height="140"></canvas>
    <div class="grid g2" style="margin-top:10px">
      <div><div class="lbl">Walk-forward · WFE ${v.walkForward.wfe}${v.walkForward.t == null ? "" : ` · ${v.walkForward.oosTrades} сделки · ${fmt.signed(v.walkForward.oosExpR, 3)}R · t ${v.walkForward.t}`}</div>
        <div class="tbl-wrap"><table class="tbl"><tr><th>Фолд</th><th>Параметри</th><th>IS R/год</th><th>OOS сделки</th><th>OOS очакв.</th></tr>
        ${v.walkForward.folds.map((f) => (f.skipped ? `<tr><td>${f.fold}</td><td colspan="4" class="note">${esc(f.skipped)}</td></tr>` : `<tr><td>${f.fold}</td><td>SL ${f.params.slAtr} · ${exitLabel(f.params)} · ×${f.params.scale}</td><td class="num">${fmt.num(f.is.rPerYear)}</td><td class="num">${f.oos.trades}</td><td class="num ${fmt.cls(f.oos.expR)}">${fmt.signed(f.oos.expR, 3)}R</td></tr>`)).join("")}</table></div></div>
      <div><div class="lbl">Monte Carlo</div>
        ${mc ? `<div class="kpis mini"><div class="kpi"><span>DD 50%</span><b>${mc.drawdown.p50}%</b></div><div class="kpi"><span>DD 95%</span><b class="warnc">${mc.drawdown.p95}%</b></div><div class="kpi"><span>Загуба</span><b>${(mc.probLoss * 100).toFixed(1)}%</b></div></div>${histogram(mc)}` : `<p class="note">Твърде малко сделки за симулация.</p>`}</div>
    </div>
    <details style="margin-top:8px"><summary class="note" style="cursor:pointer">Оптимизация · ${v.optimization.tested} комбинации (само in-sample)</summary>
      <div class="tbl-wrap"><table class="tbl"><tr><th>SL×ATR</th><th>Начин на изход</th><th>Периоди</th><th>Сделки</th><th>Очакв.</th><th>PF</th><th>DD</th></tr>
      ${v.optimization.top.map((r, i) => `<tr${i === 0 ? ' class="best"' : ""}><td>${r.params.slAtr}</td><td>${exitLabel(r.params)}</td><td>×${r.params.scale}</td><td class="num">${r.trades}</td><td class="num">${fmt.signed(r.expR, 3)}R</td><td class="num">${r.pf ?? "∞"}</td><td class="num">${fmt.pct(r.dd, 2)}</td></tr>`).join("")}</table></div></details>`;
}

// ═══════════════════ STRATEGY LAB ═══════════════════════

const lab = {
  selected: null,
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Strategy Lab</h1><p>Всяка стратегия минава оптимизация (само върху 70% от данните), тест върху останалите 30%, walk-forward и Monte Carlo. Само валидирани стратегии могат да отидат в Runner.</p></div></div>
      ${SAFETY}
      <div class="grid g3 lab-grid">
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">STR</span><h2>СТРАТЕГИИ</h2></header><div id="lb-list" class="list" style="max-height:520px;overflow:auto"></div>
            <p class="note">Създавай и редактирай правила в „Бектест“. Всяка промяна в правилата = нова версия, която трябва да се валидира отново.</p></section>
          <section class="panel"><header class="panel-head"><span class="idx">AI</span><h2>AI ЛАБОРАТОРИЯ</h2></header>
            <div class="form-grid">
              <div class="field"><label>Пазар</label><select id="lb-ai-sym"></select></div>
              <div class="field"><label>Таймфрейм</label><select id="lb-ai-tf">${TFS.map((t) => `<option ${t === "1h" ? "selected" : ""}>${t}</option>`).join("")}</select></div>
              <div class="field full"><label>Стил</label><select id="lb-ai-style"><option>trend following</option><option>mean reversion</option><option>breakout</option><option>momentum pullback</option></select></div>
              <div class="field full"><label>Бележки</label><input id="lb-ai-notes" placeholder="напр. само в посока на 4h тренда" /></div>
            </div>
            <button class="btn small" id="lb-ai-go" style="margin-top:8px">✦ ГЕНЕРИРАЙ ЧЕРНОВА</button>
            <p class="note">AI само предлага правила. Не може да ги пусне да търгуват — минават през същата валидация.</p></section>
        </div>
        <div class="stack span2">
          <section class="panel"><header class="panel-head"><span class="idx">VAL</span><h2 id="lb-title">ВАЛИДАЦИЯ</h2><span id="lb-status"></span></header>
            <div id="lb-detail" class="note">Избери стратегия.</div></section>
          <section class="panel"><header class="panel-head"><span class="idx">CRT</span><h2>КРИТЕРИИ ЗА ПРЕМИНАВАНЕ</h2><button class="chip" id="lb-crit-save">ЗАПАЗИ</button></header>
            <div class="form-grid g4" id="lb-crit"></div></section>
        </div>
      </div>`;

    $("#lb-list", el).addEventListener("click", (e) => {
      const it = e.target.closest("[data-sid]");
      if (!it) return;
      this.selected = it.dataset.sid;
      this.render(el);
    });
    $("#lb-detail", el).addEventListener("click", async (e) => {
      const b = e.target.closest("button");
      if (!b) return;
      const s = this.current();
      if (b.id === "lb-run") {
        const src = $("#lb-src", el).value;
        const body = src.startsWith("ds:") ? { datasetId: src.slice(3) } : { symbol: src.slice(4), tf: $("#lb-tf", el).value, bars: Number($("#lb-bars", el).value) };
        const { jobId } = await withBusy(b, () => api(`/lab/strategies/${s.id}/validate`, { method: "POST", body }));
        toast("Валидацията е в опашката — може да отнеме до минута.", "info");
        this.poll(el, jobId);
      } else if (b.id === "lb-deploy") {
        location.hash = "#/runner";
        setTimeout(() => document.dispatchEvent(new CustomEvent("nx:deploy", { detail: s.id })), 50);
      }
    });
    $("#lb-ai-go", el).addEventListener("click", async (e) => {
      const body = { market: $("#lb-ai-sym", el).value, tf: $("#lb-ai-tf", el).value, style: $("#lb-ai-style", el).value, notes: $("#lb-ai-notes", el).value };
      const s = await withBusy(e.currentTarget, () => api("/lab/generate", { method: "POST", body }));
      toast(`AI чернова: ${s.name} — валидирай я.`, "ok");
      this.selected = s.id;
      this.refresh(el);
    });
    $("#lb-crit-save", el).addEventListener("click", async (e) => {
      const body = {};
      $$("#lb-crit input", el).forEach((i) => (body[i.dataset.k] = Number(i.value)));
      this.state.criteria = await withBusy(e.currentTarget, () => api("/lab/criteria", { method: "PUT", body }));
      toast("Критериите са запазени. Важат за следващите валидации.", "ok");
    });
  },
  current() {
    return this.state?.strategies.find((s) => s.id === this.selected);
  },
  async poll(el, jobId) {
    for (let i = 0; i < 120; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      const j = await api(`/lab/jobs/${jobId}`).catch(() => null);
      if (!j) continue;
      if (j.status === "done") {
        toast(j.result?.passed ? "✓ Стратегията е валидирана." : "Стратегията не премина валидацията.", j.result?.passed ? "ok" : "info");
        return this.refresh(el);
      }
      if (j.status === "failed" || j.status === "cancelled") {
        toast(`Валидацията се провали: ${j.last_error || j.status}`, "error");
        return this.refresh(el);
      }
      const st = $("#lb-job", el);
      if (st) st.textContent = j.status === "running" ? "⟳ изчислява…" : "в опашката…";
    }
  },
  async refresh(el) {
    this.state = await api("/lab");
    if (!this.selected || !this.current()) this.selected = this.state.strategies[0]?.id ?? null;
    this.render(el);
  },
  render(el) {
    const st = this.state;
    if (!st) return;
    $("#lb-list", el).innerHTML = st.strategies.length
      ? st.strategies.map((s) => `<div class="item clickable ${s.id === this.selected ? "sel" : ""}" data-sid="${s.id}"><div class="head"><b>${esc(s.name)}</b>${statusTag(s.status || "draft")}</div>
          <div class="sub">v${s.version || 1}${s.validation?.outOfSample ? ` · OOS ${s.validation.outOfSample.trades} сд. · ${fmt.signed(s.validation.outOfSample.expectancyR, 2)}R` : ""}${s.deployment ? ` · ${s.deployment.paused ? "на пауза" : "в Runner"}` : ""}</div></div>`).join("")
      : `<p class="note">Няма стратегии. Създай в „Бектест“ или с AI.</p>`;
    $("#lb-ai-sym", el).innerHTML = st.symbols.map((x) => `<option>${x.symbol}</option>`).join("");
    $("#lb-ai-go", el).disabled = !st.aiEnabled;
    $("#lb-ai-go", el).title = st.aiEnabled ? "" : "AI ядрото е офлайн (ANTHROPIC_API_KEY)";
    const C = st.criteria;
    const CRIT = [["minOosTrades", "Мин. OOS сделки", 1], ["minWfT", "Мин. t-статистика", 0.1], ["minOosProfitFactor", "Мин. OOS PF", 0.05], ["minOosExpectancyR", "Мин. OOS очакв. R", 0.01], ["minWfe", "Мин. WFE", 0.05], ["maxMcDrawdown95", "Макс. MC DD 95% %", 1], ["maxMcProbLoss", "Макс. вероятн. загуба", 0.01], ["minForwardTrades", "Forward сделки за одобрение", 1]];
    if (!$("#lb-crit input", el)) $("#lb-crit", el).innerHTML = CRIT.map(([k, l, step]) => `<div class="field"><label>${l}</label><input type="number" step="${step}" data-k="${k}" value="${C[k]}" /></div>`).join("");

    const s = this.current();
    if (!s) return;
    $("#lb-title", el).textContent = `${s.name} · v${s.version || 1}`;
    $("#lb-status", el).innerHTML = statusTag(s.status || "draft");
    const running = st.jobs.find((j) => j.payload?.strategyId === s.id && ["queued", "running"].includes(j.status));
    const srcOpts = [
      ...st.symbols.filter((x) => x.source).map((x) => `<option value="sym:${x.symbol}">${x.symbol} · ${x.source === "mt5" ? "MT5" : "Binance"}</option>`),
      ...st.datasets.map((d) => `<option value="ds:${d.id}">${esc(d.name)} · ${d.bars} свещи${d.source === "synthetic" ? " (синтетични)" : ""}</option>`),
    ].join("");
    const v = s.validation && s.validation.version === s.version ? s.validation : s.validation ? { ...s.validation, stale: true } : null;
    $("#lb-detail", el).innerHTML = `
      <div class="note" style="margin-bottom:8px">${esc(s.description || "")}</div>
      <div class="row-flex" style="flex-wrap:wrap;gap:8px;align-items:flex-end">
        <div class="field"><label>Данни</label><select id="lb-src">${srcOpts || "<option disabled>няма източник — свържи MT5 или качи CSV</option>"}</select></div>
        <div class="field"><label>TF</label><select id="lb-tf">${TFS.map((t) => `<option ${t === (s.deployment?.tf || "1h") ? "selected" : ""}>${t}</option>`).join("")}</select></div>
        <div class="field"><label>Свещи</label><input id="lb-bars" type="number" value="12000" step="500" min="600" max="12000" style="width:90px" /></div>
        <button class="btn primary small" id="lb-run" ${running ? "disabled" : ""} style="flex:none">▶ ВАЛИДИРАЙ</button>
        ${["validated", "forward", "approved"].includes(s.status) ? `<button class="btn ok small" id="lb-deploy" style="flex:none">→ КЪМ RUNNER</button>` : ""}
        <span id="lb-job" class="note">${running ? "⟳ изчислява…" : ""}</span>
      </div>
      ${v?.stale ? `<p class="warnc">Последната валидация е за v${v.version}; текущата е v${s.version} — валидирай отново.</p>` : ""}
      <div style="margin-top:10px">${reportHtml(v)}</div>
      <details style="margin-top:8px"><summary class="note" style="cursor:pointer">История на версиите (${(s.versions || []).length})</summary>
        <div class="list">${(s.versions || []).slice().reverse().map((x) => `<div class="item"><div class="head"><b>v${x.version}</b><span class="note">${fmt.dt(x.at)} · ${esc(x.source || "")}</span></div><div class="sub">${esc(x.note || "")}</div></div>`).join("")}</div></details>`;
    if ($("#lb-src", el) && s.validation?.symbol) {
      const o = $(`#lb-src option[value="sym:${s.validation.symbol}"]`, el);
      if (o) o.selected = true;
    }
    const c = $(".lab-curve", el);
    if (c && v?.oosCurve) lineChart(c, [{ points: v.oosCurve.map((p) => ({ x: p.t, y: p.equity })), color: v.passed ? "#34d399" : "#f43f5e", fill: v.passed ? "rgba(52,211,153,0.18)" : "rgba(244,63,94,0.15)" }], { baseline: v.oosCurve[0]?.equity, xFormat: fmt.date });
    if (running && !this.polling) {
      this.polling = true;
      this.poll(el, running.id).finally(() => (this.polling = false));
    }
  },
};

// ═══════════════════ STRATEGY RUNNER ═══════════════════════

const runner = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Strategy Runner</h1><p>Валидираните стратегии се проверяват на всяка затворена свещ (без TradingView). Всеки сигнал минава през Autopilot → Risk Manager → paper / MT5 demo. Една свещ = най-много един сигнал, дори след рестарт.</p></div>
        <div class="actions"><button class="btn small" id="rn-now">⟳ ПРОВЕРИ СЕГА</button><button class="btn small" id="rn-rec">⚖ СВЕРКА</button></div></div>
      ${SAFETY}
      <div class="kpis" id="rn-kpis"></div>
      <div class="grid g3">
        <div class="stack span2">
          <section class="panel"><header class="panel-head"><span class="idx">RUN</span><h2>АКТИВНИ СТРАТЕГИИ</h2></header><div id="rn-list"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">NEW</span><h2>ПУСНИ ВАЛИДИРАНА СТРАТЕГИЯ</h2></header>
            <div class="form-grid">
              <div class="field full"><label>Стратегия</label><select id="rn-s"></select></div>
              <div class="field"><label>Таймфрейм</label><select id="rn-tf">${TFS.map((t) => `<option ${t === "1h" ? "selected" : ""}>${t}</option>`).join("")}</select></div>
              <div class="field full"><label>Символи</label><div id="rn-syms" class="row-flex" style="flex-wrap:wrap;gap:4px"></div></div>
            </div>
            <button class="btn primary small" id="rn-deploy" style="margin-top:8px">▶ СТАРТИРАЙ FORWARD ТЕСТ</button></section>
        </div>
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">REC</span><h2>СВЕРКА НА ПОЗИЦИИ</h2></header><div id="rn-rec-out"></div></section>
          <section class="panel"><header class="panel-head"><span class="idx">JOB</span><h2>ПОСЛЕДНИ ПРОВЕРКИ</h2></header><div id="rn-jobs" class="list" style="max-height:300px;overflow:auto"></div></section>
        </div>
      </div>`;
    document.addEventListener("nx:deploy", (e) => {
      const o = $(`#rn-s option[value="${e.detail}"]`, el);
      if (o) o.selected = true;
      this.fillSyms(el);
    });
    $("#rn-s", el).addEventListener("change", () => this.fillSyms(el));
    $("#rn-deploy", el).addEventListener("click", async (e) => {
      const id = $("#rn-s", el).value;
      const symbols = $$("#rn-syms .chip.on", el).map((b) => b.dataset.sym);
      if (!id) return toast("Няма валидирана стратегия.", "error");
      if (!symbols.length) return toast("Избери поне един символ.", "error");
      await withBusy(e.currentTarget, () => api(`/runner/${id}/deploy`, { method: "POST", body: { symbols, tf: $("#rn-tf", el).value } }));
      toast("Forward тестът започна. Сигналите идват на затворена свещ.", "ok");
      this.refresh(el);
    });
    $("#rn-now", el).addEventListener("click", async (e) => {
      await withBusy(e.currentTarget, () => api("/runner/run-now", { method: "POST" }));
      toast("Проверката е в опашката.", "ok");
      setTimeout(() => this.refresh(el), 2500);
    });
    $("#rn-rec", el).addEventListener("click", async (e) => {
      await withBusy(e.currentTarget, () => api("/runner/reconcile", { method: "POST" }));
      this.refresh(el);
    });
    $("#rn-list", el).addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const id = b.closest("[data-sid]").dataset.sid;
      const act = b.dataset.act;
      if (act === "retire" && !confirm("Пенсиониране? Стратегията спира и ще трябва нова версия + валидация.")) return;
      if (act === "approve" && !confirm("Одобряваш стратегията след forward теста?\n\nТя продължава да търгува само в paper / MT5 demo. Реалната търговия остава блокирана.")) return;
      const body = act === "pause" ? { paused: b.dataset.v === "1" } : {};
      await withBusy(b, () => api(`/runner/${id}/${act}`, { method: "POST", body }));
      this.refresh(el);
    });
  },
  fillSyms(el) {
    const st = this.state;
    const s = st.lab.strategies.find((x) => x.id === $("#rn-s", el).value);
    const chosen = new Set(s?.deployment?.symbols || (s?.validation?.symbol ? [s.validation.symbol] : []));
    $("#rn-syms", el).innerHTML = st.lab.symbols.map((x) => `<button type="button" class="chip ${chosen.has(x.symbol) ? "on" : ""}" data-sym="${x.symbol}" ${x.source ? "" : 'disabled title="няма източник на данни"'}>${x.symbol}${x.source ? "" : " ✕"}</button>`).join("");
    $$("#rn-syms .chip", el).forEach((b) => b.addEventListener("click", () => b.classList.toggle("on")));
    if (s?.deployment?.tf) $("#rn-tf", el).value = s.deployment.tf;
  },
  async refresh(el) {
    const [r, l] = await Promise.all([api("/runner"), api("/lab")]);
    this.state = { ...r, lab: l };
    this.render(el);
  },
  render(el) {
    const { deployments, reconcile, jobs, lab: l } = this.state;
    const live = deployments.filter((d) => !d.deployment.paused);
    const fwdTrades = deployments.reduce((a, d) => a + (d.forward?.trades || 0), 0);
    $("#rn-kpis", el).innerHTML = `
      <div class="kpi"><span>Активни</span><b>${live.length}</b><small>${deployments.length - live.length} на пауза</small></div>
      <div class="kpi"><span>Forward сделки</span><b>${fwdTrades}</b><small>от всички стратегии</small></div>
      <div class="kpi"><span>Сверка</span><b class="${reconcile?.issues?.some((i) => i.level === "alert") ? "neg" : "pos"}">${reconcile ? (reconcile.issues.length ? `${reconcile.issues.length} бележки` : "ОК") : "—"}</b><small>${reconcile ? fmt.dt(reconcile.at) : "още не е правена"}</small></div>
      <div class="kpi"><span>Последна проверка</span><b>${deployments[0]?.deployment.lastRun ? fmt.time(Math.max(...deployments.map((d) => d.deployment.lastRun || 0))) : "—"}</b><small>на всяка минута</small></div>`;
    $("#rn-list", el).innerHTML = deployments.length
      ? deployments.map((s) => {
          const d = s.deployment, f = s.forward;
          const stale = d.version !== s.version;
          return `<div class="item runner-item" data-sid="${s.id}">
            <div class="head"><b>${esc(s.name)} <span class="note">v${d.version} · ${d.symbols.join(", ")} · ${d.tf}</span></b><span>${statusTag(s.status)} ${d.paused ? '<span class="tag warn">пауза</span>' : '<span class="tag ok">активна</span>'}</span></div>
            ${stale ? `<div class="sub warnc">Правилата са променени (v${s.version}) — паузирана, нужна е нова валидация.</div>` : ""}
            <div class="fwd">
              <div><span>Сделки</span><b>${f?.trades ?? 0}</b></div>
              <div><span>Win %</span><b>${fmt.pct(f?.winRate ?? 0)}</b></div>
              <div><span>Средно R</span><b class="${fmt.cls(f?.avgR)}">${fmt.signed(f?.avgR ?? 0)}</b><small>очаквано ${f?.expected?.expR != null ? fmt.signed(f.expected.expR, 2) : "—"}</small></div>
              <div><span>Max DD</span><b>${fmt.pct(f?.maxDrawdownPct ?? 0, 2)}</b><small>MC 95% ${f?.expected?.mcDd95 ?? "—"}%</small></div>
              <div><span>Одобрение</span><b class="${f?.eligible ? "pos" : ""}">${f?.eligible ? "ГОТОВА" : "ЧАКА"}</b><small>${esc(f?.reason || "")}</small></div>
            </div>
            <div class="sub">старт ${fmt.dt(d.startedAt)} · последна проверка ${d.lastRun ? fmt.dt(d.lastRun) : "—"}</div>
            ${d.lastErrors?.length ? `<div class="sub warnc">${d.lastErrors.map((x) => `${esc(x.symbol)}: ${esc(x.note)}`).join(" · ")}</div>` : ""}
            ${d.lastSignals?.length ? `<details><summary>последни сигнали (${d.lastSignals.length})</summary><div class="list">${d.lastSignals.slice(0, 10).map((x) => `<div class="sub">${x.action === "buy" || x.action === "sell" ? `<span class="tag ${x.action}">${x.action}</span>` : esc(x.action)} ${esc(x.symbol)} ${x.price ?? ""} → <span class="tag ${x.status}">${esc(x.status || "")}</span> ${esc(x.note || "")}</div>`).join("")}</div></details>` : ""}
            <div class="row-flex" style="justify-content:flex-end;margin-top:6px;gap:6px">
              <button class="btn small" data-act="pause" data-v="${d.paused ? 0 : 1}" style="flex:none" ${stale && d.paused ? "disabled" : ""}>${d.paused ? "▶ ПРОДЪЛЖИ" : "❚❚ ПАУЗА"}</button>
              ${s.status === "forward" ? `<button class="btn ok small" data-act="approve" style="flex:none" ${f?.eligible ? "" : 'disabled title="нужен е успешен forward тест"'}>✓ ОДОБРИ</button>` : ""}
              <button class="btn danger small" data-act="retire" style="flex:none">✕ ПЕНСИОНИРАЙ</button>
            </div></div>`;
        }).join("")
      : `<p class="note">Нищо не търгува. Валидирай стратегия в Strategy Lab и я пусни оттук.</p>`;
    const ready = l.strategies.filter((s) => ["validated", "forward", "approved"].includes(s.status));
    const sel = $("#rn-s", el).value;
    $("#rn-s", el).innerHTML = ready.length ? ready.map((s) => `<option value="${s.id}" ${s.id === sel ? "selected" : ""}>${esc(s.name)} · v${s.version} · ${STATUS[s.status][0]}</option>`).join("") : `<option value="">— няма валидирани стратегии —</option>`;
    this.fillSyms(el);
    $("#rn-rec-out", el).innerHTML = reconcile
      ? `<div class="note">${fmt.dt(reconcile.at)} · ${reconcile.venue === "mt5" ? "MT5" : "Paper"} · ${reconcile.positions} позиции</div>${reconcile.issues.length ? `<div class="list">${reconcile.issues.map((i) => `<div class="item"><span class="tag ${i.level === "alert" ? "err" : i.level === "warn" ? "warn" : "test"}">${i.level}</span> ${esc(i.text)}</div>`).join("")}</div>` : `<p class="pos">✓ Всичко съвпада. Всички позиции имат stop loss.</p>`}`
      : `<p class="note">Сверката тече на 5 минути.</p>`;
    const JL = { "trading.runner": "Runner", "trading.reconcile": "Сверка", "trading.scan": "Скенер" };
    $("#rn-jobs", el).innerHTML = jobs.map((j) => `<div class="item"><div class="head"><b>${JL[j.type] || j.type}</b><span class="tag ${j.status}">${j.status}</span></div><div class="sub">${fmt.dt(j.finished_at || j.created_at)}${j.last_error ? ` · ${esc(j.last_error)}` : j.result?.skipped ? ` · ${esc(j.result.skipped)}` : Array.isArray(j.result) ? ` · ${j.result.reduce((a, x) => a + (x.out?.filter((o) => o.action === "buy" || o.action === "sell").length || 0), 0)} сигнала` : j.result?.issues ? ` · ${j.result.issues.length} бележки` : ""}</div></div>`).join("") || `<p class="note">—</p>`;
  },
};

// ═══════════════════ SCANNER ═══════════════════════

const REGIME_CLS = { "възходящ тренд": "pos", "низходящ тренд": "neg", волатилен: "warnc", диапазон: "", смесен: "" };
const scanner = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Market Scanner</h1><p>Режим на пазара на 1h / 4h / 1d (ADX, EMA 20/50/200, волатилност спрямо медианата) и кои валидирани стратегии имат сигнал сега. Обновява се на 15 мин.</p></div>
        <div class="actions"><button class="btn small" id="sc-run">⟳ СКАНИРАЙ СЕГА</button></div></div>
      <section class="panel"><div id="sc-out"></div></section>`;
    $("#sc-run", el).addEventListener("click", async (e) => {
      this.snap = await withBusy(e.currentTarget, () => api("/scanner/run", { method: "POST", body: {} }));
      this.render(el);
    });
  },
  async refresh(el) {
    this.snap = (await api("/runner")).scan;
    this.render(el);
  },
  render(el) {
    const s = this.snap;
    if (!s) return ($("#sc-out", el).innerHTML = `<p class="note">Още няма сканиране. Натисни СКАНИРАЙ СЕГА.</p>`);
    const cell = (r) => (!r ? "<td>—</td>" : r.error ? `<td class="note" title="${esc(r.error)}">грешка</td>` : `<td><b class="${REGIME_CLS[r.regime] ?? ""}">${r.regime}</b><div class="note">ADX ${r.adx} · ATR ${r.atrPct}% · ×${r.volRatio}</div></td>`);
    $("#sc-out", el).innerHTML = `<div class="note" style="margin-bottom:8px">${fmt.dt(s.at)}</div>
      <div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Символ</th><th>Данни</th>${s.tfs.map((t) => `<th>${t}</th>`).join("")}<th>Съгласие</th><th>Сигнали сега</th></tr>
      ${s.rows.map((r) => `<tr><td><b>${esc(r.symbol)}</b>${r.tfs["1h"]?.last ? `<div class="note">${fmt.num(r.tfs["1h"].last, 5)}</div>` : ""}</td><td>${r.source ? (r.source === "mt5" ? "MT5" : "Binance") : '<span class="note">няма</span>'}</td>
        ${r.error ? `<td colspan="${s.tfs.length}" class="note">${esc(r.error)} — свържи MT5 с EA v1.1</td>` : s.tfs.map((t) => cell(r.tfs[t])).join("")}
        <td><b class="${fmt.cls(r.alignment)}">${r.alignment > 0 ? "▲".repeat(r.alignment) : r.alignment < 0 ? "▼".repeat(-r.alignment) : "—"}</b></td>
        <td>${r.signals?.length ? r.signals.map((x) => `<span class="tag ${x.side}">${x.side}</span> ${esc(x.strategy)} <span class="note">${x.tf}</span>`).join("<br>") : '<span class="note">—</span>'}</td></tr>`).join("")}</table></div>
      <p class="note">„Сигнали сега“ е информативно — реалните входове ги прави само Runner за стратегиите, които си пуснал, на затворена свещ.</p>`;
  },
};

// ═══════════════════ CALENDAR ═══════════════════════

const IMPACT = { High: "err", Medium: "warn", Low: "", Holiday: "test" };
const calendar = {
  filter: "High",
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Икономически календар</h1><p>Важните новини за седмицата. Около „High“ новини за валутите на символа автоматичните входове (Runner, TradingView, AI) се блокират — ръчните поръчки не.</p></div>
        <div class="actions"><select id="cl-f" class="chip"><option value="High">само High</option><option value="Medium">High + Medium</option><option value="all">всички</option></select><button class="btn small" id="cl-ref">⟳ ОБНОВИ</button></div></div>
      <div class="kpis" id="cl-kpis"></div>
      <section class="panel"><div id="cl-out"></div></section>`;
    $("#cl-f", el).addEventListener("change", (e) => {
      this.filter = e.target.value;
      this.render(el);
    });
    $("#cl-ref", el).addEventListener("click", async (e) => {
      const r = await withBusy(e.currentTarget, () => api("/calendar/refresh", { method: "POST" }));
      this.state = { ...this.state, ...r };
      this.render(el);
    });
  },
  async refresh(el) {
    this.state = await api("/calendar");
    this.render(el);
  },
  render(el) {
    const s = this.state;
    const now = Date.now();
    const win = (s.blackoutMin || 0) * 60_000;
    const keep = this.filter === "all" ? () => true : this.filter === "Medium" ? (e) => ["High", "Medium"].includes(e.impact) : (e) => e.impact === "High";
    const events = s.events.filter(keep);
    const next = s.events.find((e) => e.impact === "High" && e.time > now);
    const active = s.events.filter((e) => e.impact === "High" && win && Math.abs(e.time - now) <= win);
    $("#cl-kpis", el).innerHTML = `
      <div class="kpi"><span>Блокиране</span><b class="${active.length ? "neg" : "pos"}">${!s.blackoutMin ? "ИЗКЛ." : active.length ? `${active.map((e) => e.currency).join(", ")} СЕГА` : "няма"}</b><small>±${s.blackoutMin} мин. (Risk Manager)</small></div>
      <div class="kpi"><span>Следваща High</span><b>${next ? `${esc(next.currency)} ${fmt.time(next.time)}` : "—"}</b><small>${next ? esc(next.title) : ""}</small></div>
      <div class="kpi"><span>Събития</span><b>${s.events.length}</b><small>${s.events.filter((e) => e.impact === "High").length} High</small></div>
      <div class="kpi"><span>Източник</span><b style="font-size:14px">${s.fetchedAt ? fmt.dt(s.fetchedAt) : "—"}</b><small>${esc(s.source)}${s.error ? ` · <span class="warnc">${esc(s.error)}</span>` : ""}</small></div>`;
    let day = "";
    $("#cl-out", el).innerHTML = events.length
      ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Час</th><th>Валута</th><th>Важност</th><th>Събитие</th><th>Прогноза</th><th>Предишно</th></tr>${events
          .map((e) => {
            const d = fmt.date(e.time);
            const head = d !== day ? ((day = d), `<tr><td colspan="6" class="lbl" style="padding-top:12px">${new Date(e.time).toLocaleDateString("bg-BG", { weekday: "long", day: "numeric", month: "long" })}</td></tr>`) : "";
            const inWin = e.impact === "High" && win && Math.abs(e.time - now) <= win;
            return `${head}<tr class="${e.time < now ? "past" : ""} ${inWin ? "blackout" : ""}"><td>${fmt.time(e.time)}</td><td><b>${esc(e.currency)}</b></td><td><span class="tag ${IMPACT[e.impact] ?? ""}">${esc(e.impact)}</span></td><td>${esc(e.title)}</td><td>${esc(e.forecast)}</td><td>${esc(e.previous)}</td></tr>`;
          })
          .join("")}</table></div>`
      : `<p class="note">${s.fetchedAt ? "Няма събития за този филтър." : "Календарът още не е зареден — натисни ОБНОВИ."}</p>`;
  },
};

export const labViews = { lab, runner, scanner, calendar };
