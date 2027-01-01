// Trading › Strategy Portfolio: risk shares, health of every running strategy, correlations, data quality.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const HEALTH = { healthy: ["здрава", "ok"], new: ["нова", ""], watch: ["под наблюдение", "warn"], degraded: ["влошена", "err"] };
const COLORS = ["var(--l2)", "var(--l3)", "var(--l4)", "var(--l5)", "var(--l6)", "var(--l7)", "var(--l1)", "var(--warn)"];

export const portfolio = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Портфейл</h1><p>Всички работещи стратегии като един портфейл. <b>Health Monitor</b> сравнява реалните сделки с това, което валидирането е обещало, и спира стратегия, която явно не работи. <b>Разпределението</b> дава на всяка стратегия дял от портфейлния риск. Делът намалява при влошено здраве, висока корелация с другите стратегии или неподходящ пазарен режим. Може само да <b>намали</b> позицията, никога да я увеличи.</p></div>
        <div class="actions"><button class="btn primary small" id="pf-run">⟳ ОЦЕНИ СЕГА</button></div></div>
      <div class="kpis" id="pf-kpis"></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">ALC</span><h2>РАЗПРЕДЕЛЕНИЕ НА РИСКА</h2><span class="note" id="pf-budget"></span></header><div id="pf-alloc"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">CFG</span><h2>ПРАВИЛА</h2><button class="chip" id="pf-save">ЗАПАЗИ</button></header><div id="pf-cfg"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">HLT</span><h2>ЗДРАВЕ НА СТРАТЕГИИТЕ</h2><span class="note">реални сделки срещу обещаното от валидирането</span></header><div id="pf-health"></div></section>
      <div class="grid g2" style="margin-top:14px">
        <section class="panel"><header class="panel-head"><span class="idx">COR</span><h2>КОРЕЛАЦИИ</h2><span class="note">дневен R · при малко история — общ пазар/валута</span></header><div id="pf-corr"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">DQ</span><h2>КАЧЕСТВО НА ДАННИТЕ</h2><span class="note">Market Data Quality Guard</span></header><div id="pf-dq"></div></section>
      </div>`;
    $("#pf-run", el).addEventListener("click", async (e) => {
      const { jobId } = await withBusy(e.currentTarget, () => api("/portfolio/run", { method: "POST" }));
      for (let i = 0; i < 30; i++) {
        await new Promise((r) => setTimeout(r, 700));
        const j = await api(`/lab/jobs/${jobId}`).catch(() => null);
        if (j && ["done", "failed"].includes(j.status)) {
          toast(j.status === "done" ? `Оценени ${j.result.strategies} стратегии${j.result.paused ? ` · ${j.result.paused} спрени` : ""}` : j.last_error, j.status === "done" ? "ok" : "error");
          break;
        }
      }
      this.refresh(el);
    });
    $("#pf-save", el).addEventListener("click", async (e) => {
      const v = (id) => $(id, el).value, c = (id) => $(id, el).checked;
      await withBusy(e.currentTarget, () => api("/portfolio/settings", { method: "PUT", body: { autoPause: c("#pf-auto"), allocation: c("#pf-alloc-on"), adaptive: c("#pf-adapt"), minTrades: +v("#pf-min"), maxLossStreak: +v("#pf-streak"), ddVsMc: +v("#pf-dd"), degradeT: +v("#pf-z") } }));
      toast("Правилата на портфейла са запазени.", "ok");
    });
  },
  async refresh(el) {
    this.render(el, await api("/portfolio"));
  },
  render(el, d) {
    const S = d.settings, r = d.report;
    const items = r?.items || [];
    $("#pf-kpis", el).innerHTML = `
      <div class="kpi"><span>Стратегии</span><b>${items.filter((i) => !i.paused).length} / ${items.length}</b><small>активни / пуснати</small></div>
      <div class="kpi"><span>Резултат</span><b class="${fmt.cls(r?.sumR)}">${r ? `${fmt.signed(r.sumR, 2)}R` : "—"}</b><small>${r ? `${r.trades} сделки · PF ${r.pf ?? "—"}` : "още няма оценка"}</small></div>
      <div class="kpi"><span>Макс. спад</span><b class="warnc">${r ? `${r.maxDdR}R` : "—"}</b><small>на целия портфейл</small></div>
      <div class="kpi"><span>Неразпределен риск</span><b>${r ? `${r.unallocatedPct}%` : "—"}</b><small>остава като резерв</small></div>
      <div class="kpi"><span>Спрени автоматично</span><b class="${r?.paused?.length ? "neg" : ""}">${r?.paused?.length ?? 0}</b><small>${r ? `оценка ${fmt.dt(r.at)}` : ""}</small></div>`;
    $("#pf-budget", el).textContent = r ? `бюджет ${r.budgetPct}% от баланса · ${r.riskPerTradePct}% на сделка` : "";

    $("#pf-alloc", el).innerHTML = items.length
      ? `<div class="pf-bar">${items.map((it, i) => (it.share > 0 ? `<i style="width:${it.share}%;background:${COLORS[i % COLORS.length]}" title="${esc(it.name)}: ${it.share}%"></i>` : "")).join("")}<i class="free" style="width:${r.unallocatedPct}%" title="неразпределен"></i></div>
        <div class="pf-legend">${items.map((it, i) => `<div><span style="background:${COLORS[i % COLORS.length]}"></span><b>${esc(it.name)}</b><em>${it.share}%</em><small>риск ×${it.scale ?? 1}${it.paused ? " · на пауза" : ""}${it.fit?.score != null ? ` · режим ${Math.round(it.fit.score * 100)}%` : ""}</small></div>`).join("")}<div><span class="free"></span><b>Неразпределен</b><em>${r.unallocatedPct}%</em><small>резерв</small></div></div>`
      : `<p class="note">Няма пуснати стратегии. Пусни валидирана стратегия в демо (Работещи стратегии или Откриване).</p>`;

    $("#pf-health", el).innerHTML = items.length
      ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Стратегия</th><th>Пазари</th><th>Здраве</th><th>Сделки</th><th>Средно R</th><th>Очаквано R</th><th>Спад</th><th>MC 95%</th><th>Загуби подред</th><th>Защо</th></tr>
        ${items.map((it) => { const h = it.health; return `<tr><td><b>${esc(it.name)}</b><div class="note">v${it.version} · ${esc(it.fit?.family || "")}${it.autoPaused ? ' · <b class="neg">спряна сега</b>' : it.paused ? " · на пауза" : ""}</div></td><td>${it.symbols.map(esc).join(", ")} ${esc(it.tf)}</td>
          <td><span class="tag ${HEALTH[h.status]?.[1] ?? ""}">${HEALTH[h.status]?.[0] ?? esc(h.status)}</span></td><td class="num">${h.trades}</td>
          <td class="num ${fmt.cls(h.avgR)}">${h.avgR ?? "—"}</td><td class="num">${h.expR ?? "—"}</td><td class="num">${h.ddR}R</td><td class="num">${h.mcR == null ? "—" : `${h.mcR}R`}</td><td class="num">${h.worstStreak}</td>
          <td class="note">${[...h.reasons, ...h.watch].map(esc).join(" · ") || "—"}</td></tr>`; }).join("")}</table></div>`
      : `<p class="note">—</p>`;

    if (items.length > 1) {
      const cell = (v) => (v == null ? "" : `background:color-mix(in srgb, var(${v > 0 ? "--err" : "--ok"}) ${Math.round(Math.min(0.6, Math.abs(v) * 0.6) * 100)}%, transparent)`);
      $("#pf-corr", el).innerHTML = `<div class="tbl-wrap"><table class="tbl pf-corr"><tr><th></th>${items.map((it, i) => `<th title="${esc(it.name)}">${i + 1}</th>`).join("")}</tr>
        ${items.map((a, i) => `<tr><td><b>${i + 1}</b> ${esc(a.name.slice(0, 26))}</td>${items.map((b) => (a.id === b.id ? "<td>—</td>" : `<td style="${cell(a.corr?.[b.id])}" title="${a.corrSource?.[b.id] === "returns" ? "по дневен R" : "общ пазар/валута"}">${a.corr?.[b.id] ?? "—"}${a.corrSource?.[b.id] === "overlap" ? "*" : ""}</td>`)).join("")}</tr>`).join("")}</table></div>
        <p class="note">* оценено по общ пазар или валута — още няма достатъчно дни със сделки. Висока корелация = двете стратегии губят заедно → по-малък дял.</p>`;
    } else $("#pf-corr", el).innerHTML = `<p class="note">Корелациите се смятат при поне две стратегии.</p>`;

    $("#pf-dq", el).innerHTML = `${d.quality.length ? `<div class="tbl-wrap"><table class="tbl"><tr><th>Пазар</th><th>Източник</th><th>Свещи</th><th>Състояние</th></tr>${d.quality.map((q) => `<tr><td><b>${esc(q.symbol)}</b> ${esc(q.tf)}</td><td>${esc(q.source)}</td><td class="num">${q.bars}</td><td>${q.severe ? `<span class="tag err">блокиран</span>` : q.issues.length ? `<span class="tag warn">забележки</span>` : `<span class="tag ok">чисти</span>`}${q.issues.length ? `<div class="note">${q.issues.map(esc).join(" · ")}</div>` : ""}</td></tr>`).join("")}</table></div>` : `<p class="note">Още няма заредени свещи.</p>`}
      ${d.quotes.length ? `<div class="lbl" style="margin-top:10px">Котировки от MT5</div><div class="tbl-wrap"><table class="tbl"><tr><th>Символ</th><th>Спред</th><th>Обичаен</th><th>Обновена</th></tr>${d.quotes.map((q) => `<tr><td>${esc(q.symbol)}</td><td class="num">${q.spreadBp} bp</td><td class="num">${q.typicalBp ?? "—"} bp</td><td class="num">${q.ageSec} сек.</td></tr>`).join("")}</table></div>` : ""}
      <p class="note">Нов вход в MT5 се блокира, ако котировката не се е променила ${d.dataGuard.quoteStaleSec} сек., спредът е над ${d.dataGuard.maxSpreadX}× обичайния или цената на сигнала е на над ${d.dataGuard.maxDeviationPct}% от цената при брокера.</p>`;

    if (!$("#pf-auto", el)) {
      $("#pf-cfg", el).innerHTML = `
        <label class="switch"><input type="checkbox" id="pf-auto" ${S.autoPause ? "checked" : ""} /><i></i>Спирай влошени стратегии автоматично</label>
        <label class="switch"><input type="checkbox" id="pf-alloc-on" ${S.allocation ? "checked" : ""} /><i></i>Намалявай позициите по дела в портфейла</label>
        <label class="switch"><input type="checkbox" id="pf-adapt" ${S.adaptive ? "checked" : ""} /><i></i>По-малък дял при неподходящ пазарен режим</label>
        <div class="form-grid" style="margin-top:8px">
          <div class="field"><label>Мин. сделки за оценка</label><input id="pf-min" type="number" min="5" max="200" value="${S.minTrades}" /></div>
          <div class="field"><label>Загуби подред → пауза</label><input id="pf-streak" type="number" min="3" max="50" value="${S.maxLossStreak}" /></div>
          <div class="field"><label>Спад × Monte Carlo 95%</label><input id="pf-dd" type="number" step="0.1" min="0.5" max="3" value="${S.ddVsMc}" /></div>
          <div class="field"><label>Под очакваното (z)</label><input id="pf-z" type="number" step="0.1" min="-5" max="-1" value="${S.degradeT}" /></div>
        </div>
        <p class="note">Пауза само намалява риска, затова работи във всеки режим на Autopilot. Пускането отново е твое решение.</p>`;
    }
  },
};
