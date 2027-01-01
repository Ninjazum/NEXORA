// Jarvis › Business Commander: a goal → a plan you approve → steps over NEXORA's engines → KPIs and a report.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const STATUS = { draft: ["чака одобрение", "warn"], running: ["работи", "ok"], waiting: ["чака", "warn"], paused: ["на пауза", "warn"], done: ["приключи", ""], failed: ["спряна", "err"], cancelled: ["отказана", ""] };
const STEP_WAIT = "◷";
const STEP = { pending: "○", running: "◐", done: "●", failed: "✕", skipped: "–" };
const EXAMPLES = ["Пусни 2 продукта за дома в България с 120 € реклама за 2 седмици и ми кажи кой печели.", "Намери стратегия за BTCUSD на 1h и я пусни в демо, ако издържи теста.", "Направи седмичен преглед: пазари, финанси и контент план."];

export const commander = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Business Commander</h1><p>Кажи целта с думи. Commander я превръща в <b>план от стъпки</b> върху модулите на NEXORA: Product Hunter, Launch Engine, Creative Studio, Strategy Discovery, Market Watch, playbooks. Нищо не тръгва, преди да <b>одобриш плана</b> и рекламния бюджет. Всяка стъпка минава през Autopilot с одобренията и лимитите му, а бюджетът не може да надвиши лимита „Реклама“.</p></div></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">GOAL</span><h2>НОВА МИСИЯ</h2></header><div id="cm-new"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">TPL</span><h2>БЕЗ AI — ШАБЛОН</h2></header><div id="cm-tpl"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">OPS</span><h2>МИСИИ</h2><span class="note">движат се сами на 10 мин. и след всяко одобрение</span></header><div id="cm-list"></div></section>`;
    el.addEventListener("click", (e) => this.onClick(el, e));
    el.addEventListener("change", (e) => this.onChange(el, e));
  },
  async refresh(el) {
    const d = await api("/commander");
    this.d = d;
    if (!$("#cm-goal", el)) {
      $("#cm-new", el).innerHTML = `
        <textarea id="cm-goal" rows="3" placeholder="напр. ${esc(EXAMPLES[0])}"></textarea>
        <div class="cm-ex">${EXAMPLES.map((x) => `<button class="chip" data-ex="${esc(x)}">${esc(x.slice(0, 46))}…</button>`).join("")}</div>
        <div class="row-flex" style="gap:8px;margin-top:8px;flex-wrap:wrap;align-items:flex-end">
          <div class="field"><label>Реклама € (празно = AI предлага)</label><input id="cm-ads" type="number" min="0" step="10" /></div>
          <div class="field"><label>Дни</label><input id="cm-days" type="number" min="1" max="180" placeholder="14" /></div>
          <button class="btn primary" data-act="plan" ${d.ai ? "" : "disabled"}>◈ НАПРАВИ ПЛАН</button>
        </div>
        <p class="note" id="cm-room"></p>`;
      $("#cm-tpl", el).innerHTML = `<div class="form-grid">
        <div class="field full"><label>Шаблон</label><select id="tp-t">${Object.entries(d.templates).map(([k, v]) => `<option value="${k}">${esc(v.label)}</option>`).join("")}</select></div>
        <div class="field full" data-f="keywords"><label>Ключови думи (за Hunter)</label><input id="tp-kw" placeholder="sunset lamp, star projector" /></div>
        <div class="field" data-f="count"><label>Продукти</label><input id="tp-count" type="number" min="1" max="5" value="2" /></div>
        <div class="field" data-f="symbol"><label>Пазар</label><input id="tp-sym" value="BTCUSD" /></div>
        <div class="field" data-f="tf"><label>Таймфрейм</label><select id="tp-tf"><option>1h</option><option>4h</option><option>1d</option><option>15m</option><option>30m</option></select></div>
        <div class="field" data-f="experiments"><label>Експерименти</label><input id="tp-exp" type="number" min="1" max="10" value="4" /></div>
        <div class="field"><label>Реклама €</label><input id="tp-ads" type="number" min="0" step="10" value="0" /></div>
        <div class="field"><label>Дни</label><input id="tp-days" type="number" min="1" max="180" value="14" /></div>
        <button class="btn full" data-act="tpl">⚙ СЪЗДАЙ ОТ ШАБЛОН</button></div>`;
      const syncFields = () => {
        const f = d.templates[$("#tp-t", el).value].fields;
        $$("[data-f]", el).forEach((x) => (x.hidden = !f.includes(x.dataset.f)));
      };
      $("#tp-t", el).addEventListener("change", syncFields);
      syncFields();
    }
    const c = d.context;
    $("#cm-room", el).innerHTML = `${d.ai ? "" : "Няма AI — ползвай шаблон. "}Свободно за реклама този месец: <b>${fmt.eur(d.adRoom)}</b> · CJ ${c.commerce.cj ? "✓" : "✕"} · магазини ${c.commerce.stores ?? 0} · Meta ${c.ads.meta ? "✓" : "✕"} · продукти: ${c.commerce.products.research} проучване, ${c.commerce.products.candidate} кандидати, ${c.commerce.products.testing} в тест`;
    $("#cm-list", el).innerHTML = d.missions.length ? d.missions.map((m) => this.card(m, d)).join("") : `<p class="note">Още няма мисии.</p>`;
  },
  card(m, d) {
    const st = STATUS[m.status] || [m.status, ""];
    const k = m.kpis;
    const draft = m.status === "draft";
    return `<div class="cm-card ${m.status}" data-id="${m.id}">
      <div class="ln-head"><b>${esc(m.title)}</b><span class="tag ${st[1]}">${st[0]}</span><span class="note">${esc(m.data.source)} · ${fmt.dt(m.created_at)} · реклама до ${fmt.eur(m.data.budget.adsEur)} · ${m.data.budget.days} дни</span>
        <span class="ln-actions">${draft ? `<select class="cm-rec" title="повтаряне"><option value="">еднократно</option><option value="7">всяка седмица</option><option value="14">на 2 седмици</option><option value="30">всеки месец</option></select><button class="btn primary small" data-act="approve">✓ ОДОБРИ И ПУСНИ</button>` : ""}${["running", "waiting"].includes(m.status) ? `<button class="chip" data-act="advance">⟳ ПРОВЕРИ</button><button class="chip" data-act="pause">⏸ ПАУЗА</button><button class="chip" data-act="replan" ${d.ai ? "" : "disabled"}>✎ ПРЕРАБОТИ</button><button class="chip" data-act="budget">€ БЮДЖЕТ</button>` : ""}${m.status === "paused" ? `<button class="chip" data-act="resume">▶ ПРОДЪЛЖИ</button>` : ""}${["draft", "running", "waiting", "paused"].includes(m.status) ? `<button class="chip" data-act="cancel">■ ${draft ? "ОТКАЖИ" : "СПРИ"}</button>` : ""}<button class="chip" data-act="log">☰</button></span></div>
      <div class="row-flex note" style="gap:8px;flex-wrap:wrap">${draft ? `<label>Бизнес: <select class="cm-biz"><option value="">— без бизнес —</option>${(d.businesses || []).map((b) => `<option value="${b.id}" ${b.id === m.data.businessId ? "selected" : ""}>${esc(b.name)}</option>`).join("")}</select></label><button class="chip" data-act="budget">€ БЮДЖЕТ</button>` : m.data.businessId ? `<span>бизнес: <b>${esc((d.businesses || []).find((b) => b.id === m.data.businessId)?.name || "?")}</b></span>` : ""}${Object.entries(d.budgetCategories || {}).filter(([f]) => f !== "adsEur" && m.data.budget[f] > 0).map(([f, l]) => `<span>${esc(l)}: <b>${fmt.eur(m.data.budget[f])}</b></span>`).join("")}</div>
      <div class="cm-bud"></div>
      ${m.data.recurrenceDays ? `<div class="note">↻ повтаря се на ${m.data.recurrenceDays} дни${m.data.recurredAs ? " · следващата е създадена" : ""}</div>` : ""}
      ${m.data.revision ? `<div class="cm-rev"><b>Предложен нов план за оставащото${m.data.revision.blocking ? " (мисията чака)" : ""}</b>${m.data.revision.reason ? ` — ${esc(m.data.revision.reason)}` : ""}
        <div class="cm-steps">${m.data.revision.steps.map((s) => `<div class="cm-step pending"><i>○</i><div><b>${esc(s.title)}</b> <span class="note">${esc(d.caps[s.type] || s.type)}</span>${s.why ? `<div class="note">${esc(s.why)}</div>` : ""}</div></div>`).join("")}</div>
        ${m.data.revision.newCaps.length ? `<div class="neg note">⚠ нови способности, които одобряваш с плана: ${m.data.revision.newCaps.map((c) => esc(d.caps[c] || c)).join(", ")}</div>` : ""}
        <div class="row-flex" style="gap:6px;margin-top:6px"><button class="btn primary small" data-act="rev-yes">✓ ОДОБРИ НОВИЯ ПЛАН</button><button class="btn small" data-act="rev-no">✕ ОСТАВИ СТАРИЯ</button></div></div>` : ""}
      ${m.plan.summary ? `<div class="note">${esc(m.plan.summary)}</div>` : ""}
      <div class="cm-steps">${m.plan.steps.map((s) => `<div class="cm-step ${s.state}"><i>${s.state === "waiting" ? STEP_WAIT : STEP[s.state] || "○"}</i><div><b>${esc(s.title)}</b> <span class="note">${esc(d.caps[s.type] || s.type)}${s.after?.length && s.type !== "report" ? ` · след ${s.after.join(", ")}` : s.type !== "report" && s.after && !s.after.length ? " · паралелно" : ""}</span>${s.why && draft ? `<div class="note">${esc(s.why)}</div>` : ""}${s.note ? `<div class="note">${esc(s.note)}</div>` : ""}</div>${draft && s.type !== "report" ? `<label class="note cm-skip"><input type="checkbox" data-skip="${s.id}" /> без нея</label>` : ""}</div>`).join("")}</div>
      ${m.plan.kpis.length ? `<div class="ln-eco">${m.plan.kpis.map((x) => `<span>🎯 ${esc(x.name)}: <b>${esc(x.target)}</b></span>`).join("")}</div>` : ""}
      ${draft && (m.plan.risks.length || m.plan.needsFromUser.length || m.plan.dropped.length) ? `<div class="cm-notes">${m.plan.needsFromUser.map((x) => `<div>👉 ${esc(x)}</div>`).join("")}${m.plan.risks.map((x) => `<div class="note">⚠ ${esc(x)}</div>`).join("")}${m.plan.dropped.map((x) => `<div class="note neg">отхвърлена стъпка: ${esc(x)}</div>`).join("")}</div>` : ""}
      ${!draft && (k.launches || k.experiments) ? `<div class="ln-eco">${k.launches ? `<span>пускания <b>${k.launchesDone}/${k.launches}</b></span><span>winner <b>${k.winners}</b></span><span>поръчки <b>${k.orders}</b></span><span>реклама <b>${fmt.eur(k.adSpendEur)}</b> от ${fmt.eur(k.adBudgetEur)}</span><span>реална печалба <b class="${fmt.cls(k.profitEur)}">${fmt.eur(k.profitEur)}</b></span>` : ""}${k.experiments ? `<span>експерименти <b>${k.experiments}</b></span><span>минали <b>${k.strategiesPassed}</b></span><span>в демо <b>${k.strategiesDeployed}</b></span>` : ""}</div>` : ""}
      ${m.criteria?.length ? `<div class="ln-eco">${m.criteria.map((c) => `<span>${c.met ? "✅" : "⬜"} ${esc(c.name)}: <b>${c.actual ?? 0}</b> ${esc(c.op)} ${c.value}</span>`).join("")}</div>` : ""}
      ${m.data.report ? `<div class="cm-report">📋 ${esc(m.data.report.summary)}</div>` : ""}
      <div class="ln-log" hidden>${[...m.events].reverse().map((e) => `<div class="${e.level}"><span class="note">${fmt.dt(e.at)}</span> ${esc(e.text)}</div>`).join("")}</div>
    </div>`;
  },
  async onChange(el, e) {
    const sel = e.target.closest(".cm-biz");
    if (!sel) return;
    const id = sel.closest("[data-id]").dataset.id;
    await api(`/commander/${id}/business`, { method: "PUT", body: { businessId: sel.value || null } });
    toast(sel.value ? "Мисията е към бизнеса — неговите бюджети и разрешения важат." : "Мисията е без бизнес.", "ok");
    this.refresh(el);
  },
  async onClick(el, e) {
    const ex = e.target.closest("[data-ex]");
    if (ex) return ($("#cm-goal", el).value = ex.dataset.ex);
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const card = b.closest("[data-id]");
    const id = card?.dataset.id;
    const act = b.dataset.act;
    if (act === "log") return card.querySelector(".ln-log").toggleAttribute("hidden");
    await withBusy(b, async () => {
      if (act === "plan") {
        const goal = $("#cm-goal", el).value.trim();
        if (goal.length < 8) throw new Error("Опиши целта с поне едно изречение.");
        toast("Commander планира…", "info");
        const ads = $("#cm-ads", el).value, days = $("#cm-days", el).value;
        await api("/commander/plan", { method: "POST", body: { goal, adsEur: ads === "" ? null : Number(ads), days: days === "" ? null : Number(days) } });
        $("#cm-goal", el).value = "";
        toast("Планът е готов — прегледай го и го одобри.", "ok");
      } else if (act === "tpl") {
        await api("/commander/template", { method: "POST", body: { template: $("#tp-t", el).value, adsEur: Number($("#tp-ads", el).value) || 0, days: Number($("#tp-days", el).value) || 14, fields: { keywords: $("#tp-kw", el).value, count: $("#tp-count", el).value, symbol: $("#tp-sym", el).value, tf: $("#tp-tf", el).value, experiments: $("#tp-exp", el).value } } });
        toast("Планът е готов — одобри го долу.", "ok");
      } else if (act === "approve") {
        const removeSteps = $$("[data-skip]:checked", card).map((x) => x.dataset.skip);
        const m = this.d.missions.find((x) => x.id === id);
        const rec = Number(card.querySelector(".cm-rec")?.value) || null;
        if (!confirm(`Да пусна ли мисията „${m.title}“?\n\nРекламен бюджет: до ${fmt.eur(m.data.budget.adsEur)} за ${m.data.budget.days} дни.\nВсяка стъпка с разход или промяна в магазина/акаунта пак минава през Autopilot.`)) return;
        await api(`/commander/${id}/approve`, { method: "POST", body: { removeSteps, recurrenceDays: rec } });
        toast("Мисията тръгна.", "ok");
      } else if (act === "cancel") {
        const m = this.d.missions.find((x) => x.id === id);
        if (!confirm("Да спра ли мисията?")) return;
        const cascade = m.data.launches?.length ? confirm(`Да спра ли и ${m.data.launches.length} пускания на мисията (кампаниите им отиват на пауза)?\n\nOK = спри и тях · Cancel = остави ги да довършат теста`) : false;
        await api(`/commander/${id}/cancel`, { method: "POST", body: { cascade } });
      } else if (act === "pause") {
        await api(`/commander/${id}/pause`, { method: "POST" });
      } else if (act === "resume") {
        await api(`/commander/${id}/resume`, { method: "POST" });
      } else if (act === "replan") {
        const instruction = prompt("Какво да се промени? (празно = AI преценява по резултатите досега)");
        if (instruction === null) return;
        toast("Commander преработва оставащото…", "info");
        await api(`/commander/${id}/replan`, { method: "POST", body: { instruction } });
        toast("Новият план чака одобрението ти — виж мисията.", "ok");
      } else if (act === "rev-yes" || act === "rev-no") {
        await api(`/commander/${id}/revision`, { method: "POST", body: { approve: act === "rev-yes" } });
      } else if (act === "budget") {
        const m = this.d.missions.find((x) => x.id === id);
        const box = card.querySelector(".cm-bud");
        if (box.innerHTML) return (box.innerHTML = "");
        box.innerHTML = `<div class="form-grid" style="margin-top:6px">${Object.entries(this.d.budgetCategories).map(([f, l]) => `<div class="field"><label>${esc(l)} €</label><input type="number" min="0" step="1" data-bf="${f}" value="${m.data.budget[f] || 0}" /></div>`).join("")}<div class="field"><label>Дни</label><input type="number" min="1" max="180" data-bf="days" value="${m.data.budget.days}" /></div></div><div class="note">Свободно за реклама: ${fmt.eur(this.d.adRoom)}. Другите категории се резервират от бюджета на бизнеса.</div><button class="btn small" data-act="budget-save" style="margin-top:6px">ЗАПАЗИ БЮДЖЕТА</button>`;
        return;
      } else if (act === "budget-save") {
        const body = Object.fromEntries($$("[data-bf]", card).map((i) => [i.dataset.bf, Number(i.value) || 0]));
        await api(`/commander/${id}/budget`, { method: "PUT", body });
        toast("Бюджетът е сменен.", "ok");
      } else if (act === "advance") {
        await api(`/commander/${id}/advance`, { method: "POST" });
        toast("Проверявам…", "info");
      }
      setTimeout(() => this.refresh(el), 700);
    });
  },
};
