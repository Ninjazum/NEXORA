// Jarvis › Agent Factory: create your own agents — identity, objective, tools, autonomy, model, memory, limits,
// schedule and communication — run them, rate their answers and see how they perform.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const AUT_CLS = { observe: "ok", suggest: "", act: "warn" };
const MODEL = { auto: "както реши AI Gateway", gemini: "Gemini първо", anthropic: "Claude първо", ollama: "локален (Ollama) първо" };
const SCOPE = { own: "само своята", dept: "своята + на отдела", global: "цялата обща памет" };
const DAYS = ["Нд", "Пн", "Вт", "Ср", "Чт", "Пт", "Сб"];
const blank = () => ({ name: "", dept: "assistant", objective: "", instructions: "", tools: ["get_datetime", "brain_search"], autonomy: "observe", model: { prefer: "auto", strict: false, allowPaid: false }, memoryScope: "dept", limits: { maxRunsPerDay: 12, maxToolCalls: 8 }, schedule: { kind: "manual", time: "08:00", days: null, everyMin: 240, prompt: "" }, communication: { channels: ["dashboard"], notifyOn: "findings", quietFrom: null, quietTo: null } });

export const factory = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Agent Factory</h1><p>Направи свой агент: <b>цел</b>, <b>инструменти</b>, <b>автономия</b>, <b>модел</b>, <b>памет</b>, <b>лимити</b>, <b>график</b> и <b>кога да ти пише</b>. Агентът никога не може да мине над своята автономия, да ползва доставчик, забранен в AI Gateway, да вдига лимити или сам да пише правила (само ги предлага в Решения). Всяко действие минава през Autopilot, както когато питаш Jarvis.</p></div>
        <div class="actions"><button class="btn primary small" id="fa-new">+ НОВ АГЕНТ</button></div></div>
      <div class="kpis" id="fa-kpis"></div>
      <section class="panel"><header class="panel-head"><span class="idx">TPL</span><h2>БЪРЗ СТАРТ ОТ ШАБЛОН</h2></header><div id="fa-tpl" class="row-flex" style="gap:8px;flex-wrap:wrap"></div></section>
      <div id="fa-edit"></div>
      <div id="fa-list" style="margin-top:14px"></div>`;
    $("#fa-new", el).addEventListener("click", () => this.edit(el, null));
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  async refresh(el) {
    this.s = await api("/factory");
    const s = this.s;
    const runs = s.agents.reduce((n, a) => n + a.metrics.runs, 0);
    $("#fa-kpis", el).innerHTML = `
      <div class="kpi"><span>Агенти</span><b>${s.agents.length}</b><small>${s.agents.filter((a) => a.enabled).length} включени</small></div>
      <div class="kpi"><span>По график</span><b>${s.agents.filter((a) => a.enabled && a.schedule.kind !== "manual").length}</b><small>работят сами</small></div>
      <div class="kpi"><span>Изпълнения (30 дни)</span><b>${runs}</b><small>${s.agents.reduce((n, a) => n + a.metrics.findings, 0)} с находка</small></div>
      <div class="kpi"><span>Действат сами</span><b class="${s.agents.some((a) => a.autonomy === "act") ? "warnc" : "pos"}">${s.agents.filter((a) => a.autonomy === "act").length}</b><small>автономия „Действа“</small></div>`;
    $("#fa-tpl", el).innerHTML = s.templates.map((t) => `<button class="chip" data-tpl="${t.id}" title="${esc(t.objective)}">＋ ${esc(t.name)} <span class="note">· ${esc(s.autonomy[t.autonomy].label)}${t.schedule !== "manual" ? " · по график" : ""}</span></button>`).join("");
    $("#fa-list", el).innerHTML = s.agents.length ? s.agents.map((a) => this.card(a)).join("") : `<p class="note">Още нямаш свои агенти. Започни от шаблон или с „Нов агент“.</p>`;
    // a live update re-renders the cards: keep open run lists open
    for (const id of this.openRuns || []) {
      const card = $(`[data-id="${id}"]`, el);
      if (card) this.showRuns(card, id);
    }
  },
  card(a) {
    const s = this.s, m = a.metrics;
    const dept = s.departments.find((d) => d.id === a.dept);
    const sch = a.schedule.kind === "daily" ? `всеки ${a.schedule.days?.length ? a.schedule.days.map((d) => DAYS[d]).join(", ") : "ден"} в ${a.schedule.time}` : a.schedule.kind === "interval" ? `на всеки ${a.schedule.everyMin >= 60 ? `${+(a.schedule.everyMin / 60).toFixed(1)} ч` : `${a.schedule.everyMin} мин`}` : "само ръчно";
    return `<div class="dcn-card" data-id="${a.id}">
      <div class="ln-head"><b>${esc(a.name)}</b><span class="tag ${AUT_CLS[a.autonomy]}">${esc(s.autonomy[a.autonomy].label)}</span>${dept ? `<span class="tag" style="border-color:${dept.color}">${esc(dept.name)}</span>` : ""}${a.enabled ? "" : '<span class="tag err">изключен</span>'}${m.running ? '<span class="tag ok">работи…</span>' : ""}<span class="note">${esc(sch)} · ${esc(MODEL[a.model.prefer])}${a.model.allowPaid ? " · може платен" : " · само безплатни"}</span></div>
      <div class="note">${esc(a.objective)}</div>
      <div class="note">Инструменти: ${a.effectiveTools.map((t) => `<code>${esc(t)}</code>`).join(" ")}${a.tools.some((t) => !a.effectiveTools.includes(t)) ? ` <span class="tag warn" title="${esc(a.tools.filter((t) => !a.effectiveTools.includes(t)).join(", "))}">${a.tools.filter((t) => !a.effectiveTools.includes(t)).length} не се ползват при тази автономия</span>` : ""}</div>
      <div class="note">Памет: ${esc(SCOPE[a.memoryScope])} · до ${a.limits.maxRunsPerDay} изпълнения/ден, ${a.limits.maxToolCalls} инструмента/изпълнение · пише: ${a.communication.channels.map((c) => ({ dashboard: "табло", telegram: "Telegram", discord: "Discord" })[c]).join(", ")} (${{ always: "винаги", findings: "само при находка", never: "никога" }[a.communication.notifyOn]})${a.communication.quietFrom ? ` · тихо ${a.communication.quietFrom}–${a.communication.quietTo}` : ""}</div>
      <div class="note">📊 ${m.runs} изпълнения (30 дни) · днес ${m.today}/${a.limits.maxRunsPerDay} · успешни ${m.okRate == null ? "—" : `${Math.round(m.okRate * 100)}%`} · находки ${m.findings} · ${m.avgMs ? `средно ${(m.avgMs / 1000).toFixed(1)} с` : ""} ${m.rating ? `· 👍 ${m.rating.up} 👎 ${m.rating.down}` : ""} ${Object.keys(m.providers).length ? `· ${Object.entries(m.providers).map(([p, n]) => `${p} ${n}`).join(", ")}` : ""} ${m.skipped ? `· пропуснати ${m.skipped}` : ""} ${m.lastRun ? `· последно ${fmt.dt(m.lastRun)}` : ""}</div>
      <div class="row-flex" style="gap:6px;margin-top:4px"><input class="fa-prompt" placeholder="${esc(a.schedule.prompt || "задача за агента (празно = неговата цел)")}" maxlength="4000" style="flex:1" /><button class="btn primary small" data-act="run">▶ ПУСНИ</button></div>
      <div class="fa-answer">${this.answers?.[a.id] || ""}</div>
      <div class="row-flex" style="gap:4px;margin-top:4px"><button class="chip" data-act="runs">☰ ИЗПЪЛНЕНИЯ</button><button class="chip" data-act="edit">✎ НАСТРОЙКИ</button><button class="chip" data-act="toggle">${a.enabled ? "⏸ ИЗКЛЮЧИ" : "▶ ВКЛЮЧИ"}</button><button class="chip" data-act="del">✕ ИЗТРИЙ</button></div>
      <div class="fa-runs"></div>
    </div>`;
  },
  edit(el, id) {
    const s = this.s;
    const a = id ? s.agents.find((x) => x.id === id) : blank();
    this.editing = id;
    const opt = (v, cur, label) => `<option value="${v}" ${v === cur ? "selected" : ""}>${esc(label)}</option>`;
    const need = { observe: 0, suggest: 1, act: 2 };
    $("#fa-edit", el).innerHTML = `<section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">${id ? "EDIT" : "NEW"}</span><h2>${id ? `НАСТРОЙКИ · ${esc(a.name)}` : "НОВ АГЕНТ"}</h2></header>
      <div class="form-grid">
        <div class="field"><label>Име</label><input id="fe-name" maxlength="60" value="${esc(a.name)}" placeholder="напр. Нощен пазач" /></div>
        <div class="field"><label>Отдел</label><select id="fe-dept">${s.departments.map((d) => opt(d.id, a.dept, d.name)).join("")}${opt("custom", a.dept, "друг (без отдел)")}</select></div>
        <div class="field"><label>Бизнес (по желание)</label><select id="fe-biz"><option value="">— никой —</option>${(s.businesses || []).map((b) => opt(b.id, a.businessId || "", b.name)).join("")}</select></div>
        <div class="field full"><label>Цел — какво трябва да постига</label><input id="fe-obj" maxlength="600" value="${esc(a.objective)}" /></div>
        <div class="field full"><label>Инструкции — как да работи (по желание)</label><textarea id="fe-ins" rows="3" maxlength="3000">${esc(a.instructions)}</textarea></div>
        <div class="field full"><label>Автономия</label><select id="fe-aut">${Object.entries(s.autonomy).map(([k, v]) => opt(k, a.autonomy, `${v.label} — ${v.doc}`)).join("")}</select></div>
        <div class="field full"><label>Инструменти (сивите изискват по-висока автономия и няма да се ползват)</label><div id="fe-tools" class="fa-tools">${s.tools.map((t) => `<label class="fa-tool" data-need="${need[t.needs]}" title="${esc(t.description)}"><input type="checkbox" value="${t.name}" ${a.tools.includes(t.name) ? "checked" : ""}/> <code>${t.name}</code> <span class="note">${{ observe: "чете", suggest: "предлага", act: "действа" }[t.needs]}</span></label>`).join("")}</div></div>
        <div class="field"><label>Модел</label><select id="fe-prefer">${Object.entries(MODEL).map(([k, v]) => opt(k, a.model.prefer, v)).join("")}</select></div>
        <label class="switch"><input type="checkbox" id="fe-strict" ${a.model.strict ? "checked" : ""}/><i></i>Само този модел (без резервен)</label>
        <label class="switch"><input type="checkbox" id="fe-paid" ${a.model.allowPaid ? "checked" : ""}/><i></i>Може платен доставчик (ако Gateway разрешава)</label>
        <div class="field"><label>Памет</label><select id="fe-scope">${Object.entries(SCOPE).map(([k, v]) => opt(k, a.memoryScope, v)).join("")}</select></div>
        <div class="field"><label>Изпълнения на ден</label><input id="fe-runs" type="number" min="1" max="100" value="${a.limits.maxRunsPerDay}" /></div>
        <div class="field"><label>Инструмента на изпълнение</label><input id="fe-calls" type="number" min="1" max="30" value="${a.limits.maxToolCalls}" /></div>
        <div class="field"><label>График</label><select id="fe-kind">${opt("manual", a.schedule.kind, "само ръчно")}${opt("daily", a.schedule.kind, "всеки ден в час")}${opt("interval", a.schedule.kind, "на интервал")}</select></div>
        <div class="field"><label>Час</label><input id="fe-time" type="time" value="${a.schedule.time}" /></div>
        <div class="field"><label>Интервал (мин.)</label><input id="fe-every" type="number" min="30" max="10080" value="${a.schedule.everyMin}" /></div>
        <div class="field"><label>Дни (празно = всички)</label><div class="row-flex" style="gap:4px">${DAYS.map((d, i) => `<label class="fa-day"><input type="checkbox" class="fe-day" value="${i}" ${a.schedule.days?.includes(i) ? "checked" : ""}/>${d}</label>`).join("")}</div></div>
        <div class="field full"><label>Задача по график</label><input id="fe-sprompt" maxlength="2000" value="${esc(a.schedule.prompt)}" placeholder="какво да направи при всяко пускане" /></div>
        <div class="field"><label>Къде да пише</label><div class="row-flex" style="gap:8px">${["dashboard", "telegram", "discord"].map((c) => `<label><input type="checkbox" class="fe-ch" value="${c}" ${a.communication.channels.includes(c) ? "checked" : ""} ${c === "dashboard" ? "disabled checked" : ""}/> ${{ dashboard: "табло", telegram: "Telegram", discord: "Discord" }[c]}</label>`).join("")}</div></div>
        <div class="field"><label>Кога да те безпокои</label><select id="fe-on">${opt("findings", a.communication.notifyOn, "само при находка")}${opt("always", a.communication.notifyOn, "винаги")}${opt("never", a.communication.notifyOn, "никога (само таблото)")}</select></div>
        <div class="field"><label>Тихи часове от</label><input id="fe-qf" type="time" value="${a.communication.quietFrom || ""}" /></div>
        <div class="field"><label>до</label><input id="fe-qt" type="time" value="${a.communication.quietTo || ""}" /></div>
      </div>
      <div class="row-flex" style="gap:6px;margin-top:10px"><button class="btn primary small" id="fe-save">ЗАПАЗИ</button><button class="btn small" id="fe-cancel">ОТКАЗ</button></div></section>`;
    const paint = () => {
      const lvl = need[$("#fe-aut", el).value];
      $$(".fa-tool", el).forEach((l) => l.classList.toggle("off", Number(l.dataset.need) > lvl));
    };
    $("#fe-aut", el).addEventListener("change", paint);
    paint();
    $("#fe-cancel", el).addEventListener("click", () => ($("#fa-edit", el).innerHTML = ""));
    $("#fe-save", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const v = (q) => $(q, el).value;
        const body = {
          name: v("#fe-name").trim(), dept: v("#fe-dept"), businessId: v("#fe-biz") || null, objective: v("#fe-obj").trim(), instructions: v("#fe-ins").trim(), autonomy: v("#fe-aut"),
          tools: $$("#fe-tools input:checked", el).map((x) => x.value),
          model: { prefer: v("#fe-prefer"), strict: $("#fe-strict", el).checked, allowPaid: $("#fe-paid", el).checked },
          memoryScope: v("#fe-scope"), limits: { maxRunsPerDay: +v("#fe-runs"), maxToolCalls: +v("#fe-calls") },
          schedule: { kind: v("#fe-kind"), time: v("#fe-time") || "08:00", everyMin: +v("#fe-every") || 240, days: $$(".fe-day:checked", el).map((x) => +x.value).length ? $$(".fe-day:checked", el).map((x) => +x.value) : null, prompt: v("#fe-sprompt").trim() },
          communication: { channels: ["dashboard", ...$$(".fe-ch:checked", el).map((x) => x.value).filter((c) => c !== "dashboard")], notifyOn: v("#fe-on"), quietFrom: v("#fe-qf") || null, quietTo: v("#fe-qt") || null },
        };
        if (body.autonomy === "act" && (!this.editing || this.s.agents.find((x) => x.id === this.editing)?.autonomy !== "act") && !confirm("Автономия „Действа“: агентът ще може да ползва избраните инструменти за действие (напр. съобщения в Discord, промени в CRM).\n\nВсяко действие пак минава през Autopilot и неговите одобрения и лимити. Продължаваш ли?")) return;
        if (this.editing) await api(`/factory/agents/${this.editing}`, { method: "PATCH", body });
        else await api("/factory/agents", { method: "POST", body });
        toast("Агентът е запазен.", "ok");
        $("#fa-edit", el).innerHTML = "";
        this.refresh(el);
      }),
    );
    $("#fa-edit", el).scrollIntoView({ behavior: "smooth", block: "start" });
  },
  async showRuns(card, id) {
    const runs = await api(`/factory/agents/${id}/runs`);
    $(".fa-runs", card).innerHTML = runs.length ? `<div class="list" style="margin-top:6px">${runs.map((r) => `<div class="item" data-run="${r.id}"><div class="head"><b>${r.source === "skipped" ? "⏭ пропуснато" : r.ok ? "✓" : "✕"} ${esc(String(r.input || "").slice(0, 90))}</b><span class="note">${fmt.dt(r.started_at)} · ${esc({ manual: "ръчно", schedule: "график", mission: "мисия", test: "тест", skipped: "" }[r.source] ?? r.source)} ${r.provider ? `· ${r.provider}` : ""} ${r.ms ? `· ${(r.ms / 1000).toFixed(1)} с` : ""} ${r.tools.length ? `· ${r.tools.join(", ")}` : ""}</span></div>
      <div class="sub">${esc(r.output || r.error || "").slice(0, 1200).replace(/\n/g, "<br>")}</div>
      ${r.ok ? `<div class="row-flex" style="gap:4px">${r.rating ? `<span class="note">твоята оценка: ${r.rating > 0 ? "👍" : "👎"} ${esc(r.comment || "")}</span>` : `<button class="chip" data-rate="1">👍</button><button class="chip" data-rate="-1">👎</button>`}</div>` : ""}</div>`).join("")}</div>` : `<p class="note">Още няма изпълнения.</p>`;
  },
  async onClick(el, e) {
    const tpl = e.target.closest("[data-tpl]");
    if (tpl) {
      await withBusy(tpl, () => api(`/factory/templates/${tpl.dataset.tpl}`, { method: "POST" }));
      toast("Агентът е създаден от шаблон — провери настройките му.", "ok");
      return this.refresh(el);
    }
    const rate = e.target.closest("[data-rate]");
    if (rate) {
      const card = rate.closest("[data-id]");
      const comment = prompt(rate.dataset.rate === "1" ? "Какво беше добре? (по желание — агентът ще го запомни)" : "Какво да прави иначе? (агентът ще го запомни като опит)") ?? null;
      if (comment === null) return;
      await api(`/factory/runs/${rate.closest("[data-run]").dataset.run}/rate`, { method: "POST", body: { score: Number(rate.dataset.rate), comment } });
      toast(comment.trim() ? "Оценката е записана и агентът ще я помни." : "Оценката е записана.", "ok");
      return this.showRuns(card, card.dataset.id);
    }
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const card = b.closest("[data-id]"), id = card.dataset.id;
    const a = this.s.agents.find((x) => x.id === id);
    if (b.dataset.act === "edit") return this.edit(el, id);
    if (b.dataset.act === "runs") {
      (this.openRuns ||= new Set()).add(id);
      return withBusy(b, () => this.showRuns(card, id));
    }
    await withBusy(b, async () => {
      if (b.dataset.act === "run") {
        $(".fa-answer", card).innerHTML = `<p class="note">${esc(a.name)} работи…</p>`;
        const r = await api(`/factory/agents/${id}/run`, { method: "POST", body: { prompt: $(".fa-prompt", card).value.trim() || null } });
        (this.answers ||= {})[id] = r.skipped ? `<p class="note">⏭ Пропуснато: ${esc(r.skipped)}</p>` : `<div class="dcn-body">${r.ok ? esc(r.answer).replace(/\n/g, "<br>") : `<span class="neg">${esc(r.error)}</span>`}</div><div class="note">${r.provider ? esc(r.provider) : ""} · ${(r.ms / 1000).toFixed(1)} с ${r.tools.length ? `· инструменти: ${esc(r.tools.join(", "))}` : ""}</div>`;
        const box = $(`[data-id="${id}"] .fa-answer`, el); // the card may have been re-rendered meanwhile
        if (box) box.innerHTML = this.answers[id];
      } else if (b.dataset.act === "toggle") await api(`/factory/agents/${id}`, { method: "PATCH", body: { enabled: !a.enabled } });
      else if (b.dataset.act === "del") {
        if (!confirm(`Да изтрия ли агента „${a.name}“? Записите му в паметта остават.`)) return;
        await api(`/factory/agents/${id}`, { method: "DELETE" });
        toast("Агентът е изтрит.", "ok");
      }
    });
    if (b.dataset.act !== "run") this.refresh(el);
  },
};
