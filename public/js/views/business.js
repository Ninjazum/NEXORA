// Business Hub: all your businesses — profile, budgets per category, real money (separate from forecasts and
// simulations), the Business Launch Engine stages, missions, research, agents and history.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const ST_CLS = { idea: "", validating: "warn", building: "warn", active: "ok", paused: "", archived: "" };
const STAGE_CLS = { done: "ok", skipped: "", running: "warn", waiting_owner: "warn", blocked: "err", pending: "" };
const STAGE_TXT = { done: "готово", skipped: "пропуснат", running: "работи", waiting_owner: "чака теб", blocked: "блокиран", pending: "предстои" };
const eur = (n) => `${Number(n || 0).toLocaleString("bg-BG", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

export const business = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Business Hub</h1><p>Всички твои бизнеси на едно място: <b>профил</b>, <b>бюджети по категории</b>, <b>реални пари</b> (отделно от прогнози и симулации), <b>валидиране на нова идея</b>, мисии, проучвания, агенти и история. Бюджетите ги сменяш само ти. Мисия към бизнес не може да резервира повече от свободното в неговия бюджет.</p></div>
        <div class="actions"><button class="btn primary small" id="bh-new">+ НОВ БИЗНЕС</button></div></div>
      <div id="bh-form"></div>
      <div id="bh-cards" class="grid g3"></div>
      <div id="bh-detail"></div>`;
    $("#bh-new", el).addEventListener("click", () => this.newForm(el));
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  async refresh(el) {
    this.d = await api("/business");
    const d = this.d;
    $("#bh-cards", el).innerHTML = d.list.map((b) => `<section class="panel bh-card ${this.openId === b.id ? "sel" : ""}" data-open="${b.id}" style="cursor:pointer">
      <header class="panel-head"><span class="idx">${esc(b.type.slice(0, 4).toUpperCase())}</span><h2>${esc(b.name)}</h2><span class="tag ${ST_CLS[b.status]}">${esc(d.statuses[b.status])}</span></header>
      <div class="note">${esc(b.objective || "—")}</div>
      <div class="note" style="margin-top:6px">${esc(d.types[b.type])}${b.market ? ` · ${esc(b.market)}` : ""}${b.website ? ` · <a href="${esc(b.website)}" target="_blank" rel="noopener noreferrer">${esc(b.website.replace(/^https?:\/\//, "").replace(/\/$/, ""))}</a>` : ""}${b.platform ? ` · ${esc(b.platform)}` : ""}</div>
      <div class="row-flex" style="gap:10px;margin-top:8px;flex-wrap:wrap">
        <span class="note">реално ${esc(b.finance.month)}: <b class="${b.finance.actual.net >= 0 ? "pos" : "neg"}">${eur(b.finance.actual.net)}</b></span>
        <span class="note">мисии: <b>${b.missions}</b></span>
        ${b.prospects.total ? `<span class="note">фирми: <b>${b.prospects.total}</b> (${b.prospects.qualified} подходящи)</span>` : ""}
        ${b.validationStatus ? `<span class="note">валидиране: <b>${b.validationStatus.done}/${b.validationStatus.total}</b>${b.validationStatus.stage ? ` · ${esc(b.validationStatus.stage.label)} (${STAGE_TXT[b.validationStatus.stage.status] || b.validationStatus.stage.status})` : ""}</span>` : ""}
      </div></section>`).join("");
    if (this.openId) this.detail(el, this.openId, true);
  },
  newForm(el) {
    const d = this.d;
    $("#bh-form", el).innerHTML = `<section class="panel"><header class="panel-head"><span class="idx">NEW</span><h2>НОВ БИЗНЕС</h2></header><div class="form-grid">
      <div class="field"><label>Име</label><input id="nb-name" maxlength="80" /></div>
      <div class="field"><label>Тип</label><select id="nb-type">${Object.entries(d.types).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select></div>
      <div class="field full"><label>Цел</label><input id="nb-obj" maxlength="1000" /></div>
      <div class="field"><label>Пазар</label><input id="nb-market" maxlength="300" placeholder="напр. България — малки фирми" /></div>
      <div class="field"><label>Как печели пари</label><input id="nb-model" maxlength="600" /></div>
      <div class="field"><label>Сайт (по желание)</label><input id="nb-web" maxlength="300" placeholder="https://…" /></div>
    </div><div class="row-flex" style="gap:6px;margin-top:8px"><button class="btn primary small" id="nb-save">СЪЗДАЙ</button><button class="btn small" id="nb-cancel">ОТКАЗ</button></div></section>`;
    $("#nb-cancel", el).addEventListener("click", () => ($("#bh-form", el).innerHTML = ""));
    $("#nb-save", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const b = await api("/business", { method: "POST", body: { name: $("#nb-name", el).value.trim(), type: $("#nb-type", el).value, objective: $("#nb-obj", el).value.trim(), market: $("#nb-market", el).value.trim(), model: $("#nb-model", el).value.trim(), website: $("#nb-web", el).value.trim() } });
        $("#bh-form", el).innerHTML = "";
        this.openId = b.id;
        toast("Бизнесът е създаден.", "ok");
        this.refresh(el);
      }),
    );
  },
  async detail(el, id, quiet = false) {
    this.openId = id;
    const b = await api(`/business/${id}`);
    this.b = b;
    const d = this.d;
    const f = b.financeDetail;
    const v = b.validation;
    const fin = (n, label) => `<div class="kpi"><span>${label}</span><b class="${f[n].net >= 0 ? "pos" : "neg"}">${eur(f[n].net)}</b><small>приходи ${eur(f[n].revenue)} · разходи ${eur(f[n].expenses)}</small></div>`;
    $("#bh-detail", el).innerHTML = `<section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">BIZ</span><h2>${esc(b.name)}</h2>
        <div class="row-flex" style="gap:6px;margin-left:auto"><select id="bd-status">${Object.entries(d.statuses).map(([k, s]) => `<option value="${k}" ${k === b.status ? "selected" : ""}>${esc(s)}</option>`).join("")}</select><button class="chip" data-act="close">✕</button></div></header>
      <div class="grid g2">
        <div><h3>Профил</h3><div class="form-grid">
          <div class="field full"><label>Цел</label><input id="bd-obj" value="${esc(b.objective)}" maxlength="1000" /></div>
          <div class="field"><label>Пазар</label><input id="bd-market" value="${esc(b.market)}" maxlength="300" /></div>
          <div class="field"><label>Бизнес модел</label><input id="bd-model" value="${esc(b.model)}" maxlength="600" /></div>
          <div class="field"><label>Сайт</label><input id="bd-web" value="${esc(b.website || "")}" maxlength="300" placeholder="https://…" /></div>
          <div class="field"><label>Платформа</label><input id="bd-plat" value="${esc(b.platform || "")}" maxlength="60" placeholder="OpenCart, Shopify…" /></div>
          <div class="field full"><label>Рискове (по един на ред, „!“ отпред = висок)</label><textarea id="bd-risks" rows="3">${esc(b.risks.map((r) => `${r.level === "high" ? "!" : ""}${r.text}`).join("\n"))}</textarea></div>
          <div class="field full"><label>Пътна карта (по една цел на ред, „✓“ отпред = готово)</label><textarea id="bd-road" rows="3">${esc(b.roadmap.map((r) => `${r.status === "done" ? "✓" : ""}${r.title}`).join("\n"))}</textarea></div>
        </div><button class="btn small" data-act="save-profile" style="margin-top:6px">ЗАПАЗИ ПРОФИЛА</button></div>
        <div><h3>Бюджети на месец (€)</h3><p class="note">Мисиите на този бизнес резервират от тези суми. Празно = няма бюджет (мисия не може да харчи в тази категория).</p><div class="form-grid">
          ${Object.entries(d.categories).map(([k, label]) => `<div class="field"><label>${esc(label)}</label><input type="number" min="0" step="1" class="bd-budget" data-cat="${k}" value="${b.budgets[k]?.monthly ?? ""}" /></div>`).join("")}
        </div><button class="btn small" data-act="save-budgets" style="margin-top:6px">ЗАПАЗИ БЮДЖЕТИТЕ</button></div>
      </div>
      <h3 style="margin-top:14px">Пари · ${esc(f.month)}</h3><div class="kpis">${fin("actual", "Реално")}${fin("forecast", "Прогноза")}${fin("simulated", "Симулация")}</div><p class="note">${esc(f.note)}</p>
      <div class="row-flex" style="gap:6px;flex-wrap:wrap"><select id="bm-dir"><option value="revenue">приход</option><option value="expense">разход</option></select><select id="bm-cat">${Object.entries(d.categories).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select><input id="bm-amt" type="number" min="0" step="0.01" placeholder="сума €" style="width:110px" /><select id="bm-nat"><option value="actual">реално</option><option value="forecast">прогноза</option><option value="simulated">симулация</option></select><input id="bm-note" placeholder="бележка" style="flex:1" /><button class="btn small" data-act="money">+ ЗАПИШИ</button></div>
      ${f.entries.length ? `<div class="tbl-wrap"><table class="tbl"><tr><th>Ден</th><th>Вид</th><th>Категория</th><th>Сума</th><th>Бележка</th><th></th></tr>${f.entries.map((x) => `<tr><td>${esc(x.day)}</td><td>${{ actual: "реално", forecast: "прогноза", simulated: "симулация" }[x.nature]}</td><td>${x.direction === "revenue" ? "приход" : esc(d.categories[x.category] || x.category)}</td><td class="num ${x.direction === "revenue" ? "pos" : "neg"}">${x.direction === "revenue" ? "+" : "−"}${eur(x.amount)}</td><td class="note">${esc(x.note)}</td><td><button class="chip" data-del-money="${x.id}">✕</button></td></tr>`).join("")}</table></div>` : ""}
      <div class="grid g2" style="margin-top:14px">
        <div><h3>Месец по месец (реално)</h3><div class="tbl-wrap"><table class="tbl"><tr><th>Месец</th><th>Приходи</th><th>Разходи</th><th>Резултат</th></tr>${[...b.trend.months].reverse().map((m) => `<tr><td>${esc(m.month)}${m.partial ? ' <span class="note">текущ</span>' : ""}</td><td class="num">${eur(m.revenue)}</td><td class="num">${eur(m.expenses)}</td><td class="num ${m.net >= 0 ? "pos" : "neg"}">${eur(m.net)}</td></tr>`).join("")}</table></div>${b.trend.avgNet3 == null ? "" : `<p class="note">Средно за последните 3 пълни месеца: <b>${eur(b.trend.avgNet3)}</b></p>`}</div>
        <div><h3>Всеки месец</h3><p class="note">Хостинг, наем, софтуер, абонаментна поддръжка. Записват се сами като реални пари на избрания ден. Сега постоянните разходи са ${eur(b.trend.fixedCostsEur)} на месец.</p>
          ${b.recurring.length ? `<div class="list">${b.recurring.map((r) => `<div class="item"><b>${esc(r.label)}</b> <span class="${r.direction === "revenue" ? "pos" : "neg"}">${r.direction === "revenue" ? "+" : "−"}${eur(r.amountEur)}</span> <span class="note">ден ${r.day} · ${r.direction === "revenue" ? "приход" : esc(d.categories[r.category] || r.category)}</span> <button class="chip" data-del-rec="${esc(r.id)}" aria-label="Изтрий">✕</button></div>`).join("")}</div>` : ""}
          <div class="row-flex" style="gap:6px;flex-wrap:wrap;margin-top:6px"><select id="br-dir" style="min-width:110px" aria-label="Вид"><option value="expense">разход</option><option value="revenue">приход</option></select><select id="br-cat" style="min-width:170px" aria-label="Категория">${Object.entries(d.categories).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select><input id="br-label" placeholder="за какво" style="flex:1;min-width:140px" /><input id="br-amt" type="number" min="0" step="0.01" placeholder="сума €" style="width:100px" /><input id="br-day" type="number" min="1" max="28" value="1" aria-label="Ден от месеца" style="width:64px" /><button class="btn small" data-act="recurring">+ ДОБАВИ</button></div></div>
      </div>
      <h3 style="margin-top:14px">Валидиране на идея (Business Launch Engine)</h3>
      ${v ? this.validationView(b) : `<p class="note">Провери идеята, преди да инвестираш: проучване на пазара, проблемите и конкурентите (с източници), <b>реални доказателства за интерес</b>, модел, цени, финансова проверка и твоето решение.</p><div class="form-grid"><div class="field full"><label>Идея</label><textarea id="bv-idea" rows="2" maxlength="600">${esc(b.objective)}</textarea></div><div class="field"><label>Пазар</label><input id="bv-market" value="${esc(b.market || "България")}" /></div></div><button class="btn primary small" data-act="val-start" style="margin-top:6px">▶ ЗАПОЧНИ ВАЛИДИРАНЕ</button>`}
      <div class="grid g3" style="margin-top:14px">
        <div><h3>Мисии</h3>${b.missionList.length ? `<div class="list">${b.missionList.map((m) => `<div class="item"><a href="#/commander">${esc(m.title)}</a> <span class="note">${esc(m.status)}</span></div>`).join("")}</div>` : `<p class="note">Няма. В Business Commander избери този бизнес за мисия.</p>`}</div>
        <div><h3>Проучвания</h3>${b.research.length ? `<div class="list">${b.research.map((r) => `<div class="item"><a href="#/deep-research">${esc(r.objective.slice(0, 80))}</a> <span class="note">${esc(r.status)}</span></div>`).join("")}</div>` : `<p class="note">Няма.</p>`}</div>
        <div><h3>Агенти</h3>${b.agentList.length ? `<div class="list">${b.agentList.map((a) => `<div class="item"><a href="#/factory">${esc(a.name)}</a> <span class="note">${esc(a.autonomy)}</span></div>`).join("")}</div>` : `<p class="note">Няма. В Agent Factory избери бизнес за агента.</p>`}</div>
      </div>
      <details style="margin-top:10px"><summary class="note">История (${b.events.length})</summary><div class="list">${[...b.events].reverse().map((x) => `<div class="item"><span class="note">${fmt.dt(x.at)}</span> ${esc(x.text)}</div>`).join("")}</div></details></section>`;
    $("#bd-status", el).addEventListener("change", (e) => withBusy(e.target, async () => {
      await api(`/business/${id}`, { method: "PATCH", body: { status: e.target.value } });
      this.refresh(el);
    }));
    if (!quiet) $("#bh-detail", el).scrollIntoView({ behavior: "smooth", block: "start" });
  },
  validationView(b) {
    const v = b.validation, d = this.d;
    const stage = (s) => {
      const o = s.output;
      let body = "";
      if (s.kind === "research" && o) body = `<div class="dcn-body">${esc(o.summary)}</div><div class="note">${o.sources} източника · увереност ${esc(o.confidence)} · <a href="#/deep-research">доклад</a></div>`;
      if (s.key === "model" && o) body = `<div class="note"><b>Клиент:</b> ${esc(o.customer)}<br><b>Проблем:</b> ${esc(o.problem)}<br><b>Стойност:</b> ${esc(o.valueProposition)}<br><b>Приходи:</b> ${esc(o.revenueModel)}<br><b>Канали:</b> ${esc(o.channels.join(", "))}<br><b>Допускания:</b> ${esc(o.assumptions.join("; "))}</div>`;
      if (s.key === "pricing" && o) body = `<div class="note">${o.tiers.map((t) => `<b>${esc(t.name)}</b> ${t.priceEur} € ${esc(t.period)} — ${esc(t.includes)}`).join("<br>")}<br>${o.competitorPrices.length ? `Конкуренти: ${o.competitorPrices.map((c) => `${esc(c.competitor)} ${esc(c.price)} (${esc(c.source)})`).join("; ")}` : "Няма намерени цени на конкуренти с източник."}<br><b>Допускания:</b> ${esc(o.assumptions.join("; "))}</div>`;
      if (s.key === "mvp" && o) body = `<div class="note"><b>Обхват:</b> ${esc(o.scope.join("; "))}<br><b>Извън обхвата:</b> ${esc(o.outOfScope.join("; "))}<br><b>Етапи:</b> ${o.milestones.map((m) => `${esc(m.title)} (~${m.weeks} седм.)`).join("; ")} — добавени в Задачи<br><b>Първи клиенти:</b> ${esc(o.firstCustomers)}</div>`;
      if (s.kind === "calc") {
        const r = v.feasibility?.result;
        body = r ? `<div class="note">Приходи ${eur(r.revenueEur)}/мес. · променливи разходи ${eur(r.variableCostsEur)} · <b>печалба ${eur(r.profitPerMonthEur)}/мес.</b> · принос на клиент ${eur(r.contributionPerCustomerEur)} · рентабилност при ${r.breakEvenCustomers ?? "—"} клиента${r.paybackMonths ? ` · възвращаемост ${r.paybackMonths} мес.` : ""} <i>(${esc(v.feasibility.label)})</i></div>` : "";
        if (s.status === "waiting_owner") body += `<div class="row-flex" style="gap:6px;flex-wrap:wrap;margin-top:6px"><input id="fz-price" type="number" min="0" placeholder="цена €" style="width:100px" /><input id="fz-cust" type="number" min="0" placeholder="клиенти/мес." style="width:110px" /><input id="fz-var" type="number" min="0" placeholder="разход на клиент €" style="width:140px" /><input id="fz-fixed" type="number" min="0" placeholder="постоянни €/мес." style="width:140px" /><input id="fz-setup" type="number" min="0" placeholder="начален разход €" style="width:130px" /><button class="btn small" data-act="val-feas">СМЕТНИ</button></div>`;
      }
      if (s.kind === "evidence") {
        const p = s.progress;
        body = `${p ? `<div class="note">Платили/поръчали: <b>${p.paid}</b> · разговори/записвания/отговори: <b>${p.soft}</b> · нужно: ${esc(p.rule)}</div>` : ""}${v.evidence.length ? `<div class="note">${v.evidence.map((e) => `${esc(d.evidence[e.type])} ×${e.count}${e.note ? ` — ${esc(e.note)}` : ""}`).join("<br>")}</div>` : ""}<div class="row-flex" style="gap:6px;flex-wrap:wrap;margin-top:6px"><select id="ev-type">${Object.entries(d.evidence).map(([k, l]) => `<option value="${k}">${esc(l)}</option>`).join("")}</select><input id="ev-count" type="number" min="1" value="1" style="width:70px" /><input id="ev-note" placeholder="какво точно (кой, кога)" style="flex:1" /><button class="btn small" data-act="val-ev">+ ДОБАВИ</button></div>`;
      }
      if (s.kind === "review" && o) body = `<div class="note">Реално за ${esc(o.month)}: приходи ${eur(o.actual.revenue)} · разходи ${eur(o.actual.expenses)} · нето ${eur(o.actual.net)} · фирми ${o.prospects.total} (${o.prospects.inCrm} в CRM)</div>`;
      if (s.answer) body += `<div class="note">Решение: <b>${esc((STAGES_OPT[s.key] || {})[s.answer.option] || s.answer.option)}</b> (${esc(s.answer.by || "")})</div>`;
      const acts = [];
      if (s.status === "waiting_owner" && ["owner", "review"].includes(s.kind)) acts.push(`<button class="chip" data-stage="${s.key}">✓ ГОТОВО</button>`);
      if (s.status === "waiting_owner" && s.kind === "decision") acts.push(`<a class="chip" href="#/decisions">❓ РЕШИ В „РЕШЕНИЯ“</a>`);
      if (!["done", "skipped"].includes(s.status) && s.status !== "pending") acts.push(`<button class="chip" data-skip="${s.key}">⏭ ПРОПУСНИ</button>`);
      if (s.status === "blocked") acts.push(`<button class="chip" data-act="val-adv">⟳ ОПИТАЙ ПАК</button>`);
      return `<div class="bv-stage ${s.status}"><div class="ln-head"><span class="tag ${STAGE_CLS[s.status] || ""}">${STAGE_TXT[s.status] || s.status}</span><b>${esc(s.label)}</b>${s.note ? `<span class="note">${esc(s.note)}</span>` : ""}${s.label_note ? `<span class="tag warn">${esc(s.label_note)}</span>` : ""}</div>${s.doc && !["done", "skipped"].includes(s.status) ? `<div class="note">${esc(s.doc)}</div>` : ""}${body}${acts.length ? `<div class="row-flex" style="gap:4px;margin-top:4px">${acts.join("")}</div>` : ""}</div>`;
    };
    return `<div class="note">Идея: <b>${esc(v.idea)}</b> · пазар: ${esc(v.market)} · ${esc({ running: "тече", stopped: "спряно", done: "завършено" }[v.status] || v.status)} <button class="chip" data-act="val-adv">⟳ ПРОВЕРИ</button></div><div class="bv-stages">${v.stages.map(stage).join("")}</div>`;
  },
  async onClick(el, e) {
    const open = e.target.closest("[data-open]");
    if (open && !e.target.closest("button,a,select,input")) return this.detail(el, open.dataset.open);
    const id = this.openId;
    const dr = e.target.closest("[data-del-rec]");
    if (dr) return withBusy(dr, async () => {
      await api(`/business/${this.openId}`, { method: "PATCH", body: { recurring: this.b.recurring.filter((r) => r.id !== dr.dataset.delRec) } });
      this.refresh(el);
    });
    const dm = e.target.closest("[data-del-money]");
    if (dm) {
      if (!confirm("Да изтрия ли този запис?")) return;
      await api(`/business/money/${dm.dataset.delMoney}`, { method: "DELETE" });
      return this.detail(el, id, true);
    }
    const st = e.target.closest("[data-stage]");
    const sk = e.target.closest("[data-skip]");
    if (st || sk) {
      const key = (st || sk).dataset.stage || (sk || st).dataset.skip;
      const note = sk ? prompt("Защо пропускаш етапа? (остава видимо в историята)") : "";
      if (sk && note === null) return;
      await withBusy(st || sk, () => api(`/business/${id}/validation/stage/${key}`, { method: "POST", body: { skip: Boolean(sk), note } }));
      return this.refresh(el);
    }
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const act = b.dataset.act;
    if (act === "close") {
      this.openId = null;
      $("#bh-detail", el).innerHTML = "";
      return this.refresh(el);
    }
    await withBusy(b, async () => {
      if (act === "save-profile") {
        const lines = (q) => $(q, el).value.split("\n").map((x) => x.trim()).filter(Boolean);
        await api(`/business/${id}`, { method: "PATCH", body: { objective: $("#bd-obj", el).value.trim(), market: $("#bd-market", el).value.trim(), model: $("#bd-model", el).value.trim(), website: $("#bd-web", el).value.trim(), platform: $("#bd-plat", el).value.trim(), risks: lines("#bd-risks").map((t) => ({ text: t.replace(/^!/, "").slice(0, 300), level: t.startsWith("!") ? "high" : "medium" })), roadmap: lines("#bd-road").map((t) => ({ title: t.replace(/^✓/, "").slice(0, 160), status: t.startsWith("✓") ? "done" : "planned" })) } });
        toast("Профилът е запазен.", "ok");
      } else if (act === "save-budgets") {
        const budgets = {};
        for (const i of [...el.querySelectorAll(".bd-budget")]) if (i.value !== "") budgets[i.dataset.cat] = { monthly: Number(i.value) };
        await api(`/business/${id}`, { method: "PATCH", body: { budgets } });
        toast("Бюджетите са запазени.", "ok");
      } else if (act === "money") {
        await api(`/business/${id}/money`, { method: "POST", body: { direction: $("#bm-dir", el).value, category: $("#bm-cat", el).value, amountEur: Number($("#bm-amt", el).value), nature: $("#bm-nat", el).value, note: $("#bm-note", el).value } });
        toast("Записано.", "ok");
      } else if (act === "recurring") {
        const label = $("#br-label", el).value.trim(), amountEur = Number($("#br-amt", el).value);
        if (label.length < 2 || !(amountEur > 0)) return toast("Напиши за какво е и сумата.", "warn");
        await api(`/business/${id}`, { method: "PATCH", body: { recurring: [...this.b.recurring, { id: "new", label, direction: $("#br-dir", el).value, category: $("#br-cat", el).value, amountEur, day: Number($("#br-day", el).value) || 1, posted: "2000-01" }] } });
        toast("Добавено. Първият запис е на следващата дата.", "ok");
      } else if (act === "val-start") {
        await api(`/business/${id}/validation/start`, { method: "POST", body: { idea: $("#bv-idea", el).value.trim(), market: $("#bv-market", el).value.trim() } });
        toast("Валидирането започна — първо проучване на възможността.", "ok");
      } else if (act === "val-adv") await api(`/business/${id}/validation/advance`, { method: "POST" });
      else if (act === "val-ev") {
        await api(`/business/${id}/validation/evidence`, { method: "POST", body: { type: $("#ev-type", el).value, count: Number($("#ev-count", el).value) || 1, note: $("#ev-note", el).value.trim() } });
        toast("Доказателството е записано.", "ok");
      } else if (act === "val-feas") {
        await api(`/business/${id}/validation/feasibility`, { method: "POST", body: { priceEur: $("#fz-price", el).value, customersPerMonth: $("#fz-cust", el).value, variableCostPerCustomerEur: $("#fz-var", el).value, fixedCostsPerMonthEur: $("#fz-fixed", el).value, setupCostEur: $("#fz-setup", el).value } });
      }
    });
    this.refresh(el);
  },
};
const STAGES_OPT = { decision: { go: "Продължи към MVP", pivot: "Промени идеята", stop: "Спри" }, scale: { scale: "Разшири", improve: "Подобри", stop: "Спри" } };
