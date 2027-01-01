// Jarvis › Автоматизации (Automation Builder): workflows as a chain of steps — trigger, conditions, AI, agents,
// approvals, delays, e-mails — validated before activation, tested in a dry run, versioned, with run history.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const TEMPLATES = {
  condition: { left: "{{input.category}}", op: "eq", right: "quote", then: "", else: "end" },
  transform: { set: { greeting: "Здравейте, {{input.name}}" } },
  ai: { prompt: "Обобщи в 2 изречения: {{input.message}}" },
  agent: { agentId: "", task: "Провери {{input.name}} и предложи следваща стъпка" },
  research: { objective: "Пазар за {{input.topic}} в България", depth: "quick" },
  task: { title: "Проследи {{input.name}}", dept: "assistant" },
  notify: { title: "Ново събитие", text: "{{input.summary}}" },
  memory: { title: "Бележка за {{input.name}}", text: "{{steps.s1.output.text}}" },
  http: { method: "GET", url: "https://example.com/api?q={{input.q}}", body: "" },
  email: { to: "{{input.email}}", subject: "Относно вашето запитване", body: "{{vars.greeting}}!" },
  approval: { title: "Да продължа ли с {{input.name}}?", body: "", else: "end" },
  consult: { question: "Как да постъпим с {{input.name}}?", options: ["Обади се", "Изпрати оферта"] },
  delay: { minutes: 1440 },
};
const RST = { running: ["работи", "ok"], waiting: ["чака", "warn"], done: ["готово", "ok"], failed: ["грешка", "err"], cancelled: ["спрян", ""] };
const STEP_ST = { done: "ok", approved: "ok", simulated: "", waiting: "warn", rejected: "err", error: "err", cancelled: "" };

export const automations = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Автоматизации</h1><p>Процеси от стъпки: <b>задействане</b> (ръчно, по график, webhook или събитие) → условия, AI, агенти, проучвания, задачи, имейли. Преди активиране всеки процес се <b>проверява</b>: имейл или HTTP POST трябва да има стъпка <b>„Одобрение“</b> преди себе си по всеки път, без цикли. <b>Тестът</b> не изпълнява нищо навън. Всяко запазване е нова версия. Процесът не дава права: агентите остават със своята автономия.</p></div>
        <div class="actions"><button class="btn small" id="au-new">+ НОВ ПРОЦЕС</button></div></div>
      <section class="panel"><header class="panel-head"><span class="idx">AI</span><h2>ОПИШИ ПРОЦЕСА С ДУМИ</h2></header><div class="row-flex" style="gap:6px"><input id="au-desc" style="flex:1" placeholder="напр. Когато дойде ново запитване в LeadPilot за оферта, създай задача и ме уведоми" /><button class="btn primary small" id="au-propose">✎ ПРЕДЛОЖИ</button></div><p class="note">AI прави само чернова. Ти я проверяваш, тестваш и активираш.</p></section>
      <div id="au-list" style="margin-top:14px"></div>
      <div id="au-edit"></div>`;
    $("#au-new", el).addEventListener("click", () => this.edit(el, null));
    $("#au-propose", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const r = await api("/automations/propose", { method: "POST", body: { description: $("#au-desc", el).value.trim() } });
        toast(r.validation.ok ? "Черновата е готова — провери я и я тествай." : `Черновата има проблеми: ${r.validation.errors.length}`, r.validation.ok ? "ok" : "warn");
        await this.refresh(el);
        this.edit(el, r.workflow.id);
      }),
    );
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  async refresh(el) {
    const d = await api("/automations");
    this.d = d;
    $("#au-list", el).innerHTML = d.list.length ? d.list.map((w) => `<div class="dcn-card" data-wf="${w.id}"><div class="ln-head"><b>${esc(w.name)}</b><span class="tag ${w.status === "active" ? "ok" : w.status === "paused" ? "warn" : ""}">${{ active: "активен", paused: "пауза", draft: "чернова" }[w.status]}</span>${w.validation.ok ? "" : `<span class="tag err">${w.validation.errors.length} проблема</span>`}<span class="note">v${w.version} · ${esc(this.trig(w.definition.trigger))} · ${w.definition.steps.length} стъпки · ${esc(w.created_by || "")}</span></div>
      ${w.runs.length ? `<div class="note">Последни: ${w.runs.map((r) => `<span class="tag ${RST[r.status]?.[1] || ""}">${r.dry ? "тест · " : ""}${RST[r.status]?.[0] || r.status}</span> ${fmt.dt(r.started_at)}`).join(" · ")}</div>` : ""}
      <div class="row-flex" style="gap:4px;margin-top:4px"><button class="chip" data-act="open">✎ ОТВОРИ</button>${w.status === "active" ? `<button class="chip" data-act="pause">⏸ ПАУЗА</button>` : `<button class="chip" data-act="activate" ${w.validation.ok ? "" : "disabled"}>▶ АКТИВИРАЙ</button>`}<button class="chip" data-act="del">✕</button></div></div>`).join("") : `<p class="note">Още няма процеси.</p>`;
    if (this.openId) this.loadRuns(el, this.openId);
  },
  trig(t) {
    if (t.type === "event") return `събитие: ${this.d?.events?.[t.event] || t.event}`;
    if (t.type === "schedule") return t.schedule?.kind === "daily" ? `всеки ден ${t.schedule.time}` : `на ${t.schedule?.everyMin} мин.`;
    return { manual: "ръчно", webhook: "webhook" }[t.type];
  },
  async edit(el, id) {
    this.openId = id;
    const w = id ? await api(`/automations/${id}`) : { name: "Нов процес", definition: { trigger: { type: "manual" }, steps: [{ id: "s1", type: "task", name: "", config: TEMPLATES.task }] }, versions: [], runs: [], validation: { ok: true, errors: [] } };
    this.w = w;
    this.steps = structuredClone(w.definition.steps);
    const t = w.definition.trigger;
    const d = this.d;
    $("#au-edit", el).innerHTML = `<section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">${id ? `v${w.version}` : "NEW"}</span><h2>${id ? "ПРОЦЕС" : "НОВ ПРОЦЕС"}</h2><button class="chip" data-act="close" style="margin-left:auto">✕</button></header>
      <div class="form-grid"><div class="field"><label>Име</label><input id="ae-name" value="${esc(w.name)}" maxlength="80" /></div>
        <div class="field"><label>Задейства се</label><select id="ae-trig">${["manual", "schedule", "webhook", "event"].map((x) => `<option value="${x}" ${x === t.type ? "selected" : ""}>${{ manual: "ръчно", schedule: "по график", webhook: "webhook (от друга система)", event: "събитие в NEXORA" }[x]}</option>`).join("")}</select></div>
        <div class="field" data-tf="event"><label>Събитие</label><select id="ae-event">${Object.entries(d.events).map(([k, v]) => `<option value="${k}" ${k === t.event ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
        <div class="field" data-tf="schedule"><label>График</label><select id="ae-skind"><option value="daily" ${t.schedule?.kind !== "interval" ? "selected" : ""}>всеки ден в</option><option value="interval" ${t.schedule?.kind === "interval" ? "selected" : ""}>на интервал (мин.)</option></select></div>
        <div class="field" data-tf="schedule"><label>Час / минути</label><input id="ae-sval" value="${t.schedule?.kind === "interval" ? t.schedule.everyMin : t.schedule?.time || "08:00"}" /></div></div>
      ${w.hookUrl ? `<p class="note" data-tf="webhook">Адрес за webhook (пази го като парола): <code>${esc(location.origin + w.hookUrl)}</code> · по желание заглавка <code>Idempotency-Key</code></p>` : ""}
      <p class="note">В текстовете ползвай <code>{{input.поле}}</code>, <code>{{vars.име}}</code>, <code>{{steps.s1.output.text}}</code>. Следващата стъпка по подразбиране е следващата в списъка; „end“ спира процеса.</p>
      <div id="ae-steps"></div>
      <div class="row-flex" style="gap:6px;margin-top:8px"><select id="ae-addtype">${Object.entries(d.stepTypes).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join("")}</select><button class="btn small" data-act="add">+ СТЪПКА</button></div>
      <div id="ae-val" style="margin-top:8px"></div>
      <div class="row-flex" style="gap:6px;margin-top:8px;flex-wrap:wrap"><button class="btn small" data-act="validate">✓ ПРОВЕРИ</button><button class="btn primary small" data-act="save">ЗАПАЗИ (нова версия)</button>${id ? `<button class="btn small" data-act="test">⚗ ТЕСТ</button><button class="btn small" data-act="run" ${w.status === "active" ? "" : "disabled"}>▶ ПУСНИ</button>` : ""}<input id="ae-input" style="flex:1;min-width:240px" placeholder='данни за тест/пускане, напр. {"name":"Иван","email":"ivan@example.com","category":"quote"}' /></div>
      ${w.versions.length ? `<p class="note">Версии: ${w.versions.map((v) => `v${v.version} (${esc(v.by || "")}, ${fmt.dt(v.at)})`).join(" · ")}</p>` : ""}
      <h3 style="margin-top:12px">Изпълнения</h3><div id="ae-runs"></div></section>`;
    const syncTrig = () => $$("[data-tf]", el).forEach((x) => (x.hidden = x.dataset.tf !== $("#ae-trig", el).value));
    $("#ae-trig", el).addEventListener("change", syncTrig);
    syncTrig();
    this.renderSteps(el);
    this.showValidation(el, w.validation);
    if (id) this.loadRuns(el, id);
    $("#au-edit", el).scrollIntoView({ behavior: "smooth", block: "start" });
  },
  renderSteps(el) {
    const d = this.d;
    $("#ae-steps", el).innerHTML = this.steps.map((s, i) => `<div class="dcn-card" data-si="${i}"><div class="ln-head"><b>${i + 1}.</b><input class="st-id" value="${esc(s.id)}" style="width:70px" title="идентификатор" /><select class="st-type">${Object.entries(d.stepTypes).map(([k, v]) => `<option value="${k}" ${k === s.type ? "selected" : ""}>${esc(v)}</option>`).join("")}</select><input class="st-name" value="${esc(s.name || "")}" placeholder="описание" style="flex:1" /><span class="ln-actions"><button class="chip" data-mv="-1">↑</button><button class="chip" data-mv="1">↓</button><button class="chip" data-rm>✕</button></span></div>
      <textarea class="st-cfg" rows="${Math.min(8, 2 + JSON.stringify(s.config, null, 1).split("\n").length)}" spellcheck="false" style="font-family:monospace;font-size:12px;width:100%">${esc(JSON.stringify(s.config, null, 2))}</textarea>
      <div class="row-flex note" style="gap:6px">следваща: <input class="st-next" value="${esc(s.next || "")}" placeholder="(по ред)" style="width:90px" /> при грешка: <input class="st-err" value="${esc(s.onError || "stop")}" style="width:90px" title="stop · continue · id на стъпка" /> повтори: <input class="st-retry" type="number" min="0" max="5" value="${s.retry?.max || 0}" style="width:50px" /> пъти</div></div>`).join("");
    $$(".st-type", el).forEach((sel) => sel.addEventListener("change", (e) => {
      const i = Number(e.target.closest("[data-si]").dataset.si);
      this.collect(el);
      this.steps[i].type = e.target.value;
      this.steps[i].config = structuredClone(TEMPLATES[e.target.value]);
      this.renderSteps(el);
    }));
  },
  collect(el) {
    const out = [];
    for (const card of $$("[data-si]", el)) {
      let config;
      try {
        config = JSON.parse($(".st-cfg", card).value || "{}");
      } catch {
        throw new Error(`Стъпка ${$(".st-id", card).value}: настройките не са валиден JSON.`);
      }
      const s = { id: $(".st-id", card).value.trim(), type: $(".st-type", card).value, name: $(".st-name", card).value.trim(), config, onError: $(".st-err", card).value.trim() || "stop", retry: { max: Number($(".st-retry", card).value) || 0, backoffSec: 60 } };
      const next = $(".st-next", card).value.trim();
      if (next) s.next = next;
      out.push(s);
    }
    this.steps = out;
    return out;
  },
  definition(el) {
    const type = $("#ae-trig", el).value;
    const trigger = { type };
    if (type === "event") trigger.event = $("#ae-event", el).value;
    if (type === "schedule") {
      const kind = $("#ae-skind", el).value, v = $("#ae-sval", el).value.trim();
      trigger.schedule = kind === "interval" ? { kind, everyMin: Number(v) || 60, days: null } : { kind, time: v || "08:00", days: null };
    }
    return { trigger, steps: this.collect(el) };
  },
  showValidation(el, v) {
    $("#ae-val", el).innerHTML = v.ok ? `<span class="tag ok">процесът е валиден</span>` : `<div class="dcn-card high"><b>Проблеми:</b><ul>${v.errors.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></div>`;
  },
  async loadRuns(el, id) {
    const box = $("#ae-runs", el);
    if (!box) return;
    const w = await api(`/automations/${id}`);
    box.innerHTML = w.runs.length ? w.runs.map((r) => `<div class="dcn-card" data-run="${r.id}"><div class="ln-head"><span class="tag ${RST[r.status]?.[1] || ""}">${r.dry ? "ТЕСТ · " : ""}${RST[r.status]?.[0] || r.status}</span><span class="note">v${r.version} · ${esc(r.trigger)} · ${fmt.dt(r.started_at)}${r.error ? ` · ${esc(r.error)}` : ""}</span>${["running", "waiting"].includes(r.status) ? `<button class="chip" data-act="cancelrun">■ СПРИ</button>` : ""}</div>
      <div class="row-flex" style="gap:4px;flex-wrap:wrap">${r.steps.map((s) => `<span class="tag ${STEP_ST[s.status] || ""}" title="${esc(JSON.stringify(s.output || s.note || "").slice(0, 400))}">${esc(s.id)}: ${esc(s.status)}</span>`).join("")}</div></div>`).join("") : `<p class="note">Още няма изпълнения.</p>`;
  },
  async onClick(el, e) {
    const card = e.target.closest("[data-si]");
    if (card && (e.target.closest("[data-mv]") || e.target.closest("[data-rm]"))) {
      this.collect(el);
      const i = Number(card.dataset.si);
      if (e.target.closest("[data-rm]")) this.steps.splice(i, 1);
      else {
        const j = i + Number(e.target.closest("[data-mv]").dataset.mv);
        if (j >= 0 && j < this.steps.length) [this.steps[i], this.steps[j]] = [this.steps[j], this.steps[i]];
      }
      return this.renderSteps(el);
    }
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const wfId = b.closest("[data-wf]")?.dataset.wf;
    const act = b.dataset.act;
    if (act === "open") return this.edit(el, wfId);
    if (act === "close") {
      this.openId = null;
      return ($("#au-edit", el).innerHTML = "");
    }
    if (act === "add") {
      this.collect(el);
      const type = $("#ae-addtype", el).value;
      let n = this.steps.length + 1;
      while (this.steps.some((s) => s.id === `s${n}`)) n++;
      this.steps.push({ id: `s${n}`, type, name: "", config: structuredClone(TEMPLATES[type]) });
      return this.renderSteps(el);
    }
    await withBusy(b, async () => {
      const input = () => {
        const v = $("#ae-input", el)?.value.trim();
        if (!v) return {};
        try {
          return JSON.parse(v);
        } catch {
          throw new Error("Данните за теста трябва да са JSON.");
        }
      };
      if (act === "validate") this.showValidation(el, await api("/automations/validate", { method: "POST", body: { definition: this.definition(el) } }));
      else if (act === "save") {
        const body = { name: $("#ae-name", el).value.trim(), definition: this.definition(el) };
        const r = this.openId ? await api(`/automations/${this.openId}`, { method: "PUT", body }) : await api("/automations", { method: "POST", body });
        toast(r.validation.ok ? `Запазено (v${r.workflow.version}).` : `Запазено като чернова с ${r.validation.errors.length} проблема.`, r.validation.ok ? "ok" : "warn");
        await this.refresh(el);
        return this.edit(el, r.workflow.id);
      } else if (act === "test") {
        await api(`/automations/${this.openId}/test`, { method: "POST", body: { input: input() } });
        toast("Тестът тръгна — нищо не се изпълнява навън.", "info");
        setTimeout(() => this.loadRuns(el, this.openId), 1500);
      } else if (act === "run") {
        if (!confirm("Да пусна ли процеса истински? Стъпките с одобрение ще те питат в „Решения“.")) return;
        await api(`/automations/${this.openId}/run`, { method: "POST", body: { input: input() } });
        setTimeout(() => this.loadRuns(el, this.openId), 1500);
      } else if (act === "cancelrun") {
        await api(`/automations/runs/${b.closest("[data-run]").dataset.run}/cancel`, { method: "POST" });
        this.loadRuns(el, this.openId);
      } else if (act === "activate" || act === "pause") {
        await api(`/automations/${wfId}/status`, { method: "POST", body: { status: act === "activate" ? "active" : "paused" } });
        this.refresh(el);
      } else if (act === "del") {
        if (!confirm("Да изтрия ли процеса? Историята на изпълненията остава.")) return;
        await api(`/automations/${wfId}`, { method: "DELETE" });
        this.refresh(el);
      }
    });
  },
};
