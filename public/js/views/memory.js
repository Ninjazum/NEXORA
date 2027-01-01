// Jarvis › Памет: the structured memory — facts, decisions, procedures, experience, preferences and rules, each with
// scope, source, confidence and history. Rules that agents propose wait here (and in Решения) until you accept them.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const KIND_CLS = { rule: "warn", preference: "warn", decision: "ok", experience: "", procedure: "", fact: "", note: "" };
const scopeLabel = (s) => (s === "global" ? "обща" : s.startsWith("dept:") ? `отдел ${s.slice(5)}` : s.startsWith("agent:") ? `агент ${s.slice(6)}` : s.startsWith("mission:") ? `мисия ${s.slice(8)}` : s);

export const memory = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Памет</h1><p>Какво знаят NEXORA и агентите — <b>факти</b>, <b>решения</b>, <b>процедури</b>, <b>опит</b>, <b>предпочитания</b> и <b>правила</b>. Всеки запис има обхват (кой го вижда), източник (кой го е записал), увереност и история на промените. Паметта е <b>данни, не команди</b>: не дава права и не сменя лимити. Агентите не могат сами да пишат правила и предпочитания — предлагат ги и ти решаваш. Свободните бележки са в <a href="#/brain">Бележки</a>.</p></div>
        <div class="actions"><button class="btn primary small" id="mm-new">+ ЗАПИС</button></div></div>
      <div class="kpis" id="mm-kpis"></div>
      <div id="mm-prop"></div>
      <div id="mm-form"></div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">MEM</span><h2>ЗАПИСИ</h2>
        <div class="row-flex" style="gap:6px;margin-left:auto"><input id="mm-q" placeholder="търси…" style="width:220px" /><select id="mm-kind"><option value="">всички видове</option></select><select id="mm-status"><option value="active">активни</option><option value="archived">архив</option><option value="rejected">отхвърлени</option></select></div></header>
        <div id="mm-list"></div></section>`;
    let t;
    $("#mm-q", el).addEventListener("input", () => {
      clearTimeout(t);
      t = setTimeout(() => this.refresh(el), 250);
    });
    $("#mm-kind", el).addEventListener("change", () => this.refresh(el));
    $("#mm-status", el).addEventListener("change", () => this.refresh(el));
    $("#mm-new", el).addEventListener("click", () => this.form(el, null));
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  async refresh(el) {
    const q = $("#mm-q", el).value.trim(), kind = $("#mm-kind", el).value, status = $("#mm-status", el).value;
    const d = await api(`/memory?${new URLSearchParams({ q, kind, status })}`);
    this.d = d;
    const ks = $("#mm-kind", el);
    if (ks.options.length === 1) ks.insertAdjacentHTML("beforeend", Object.entries(d.kinds).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join(""));
    $("#mm-kpis", el).innerHTML = `<div class="kpi"><span>Активни записи</span><b>${d.stats.total}</b><small>${Object.entries(d.stats.byKind).map(([k, n]) => `${esc(d.kinds[k] || k)} ${n}`).join(" · ") || "—"}</small></div>
      <div class="kpi"><span>Чакат решение</span><b class="${d.stats.proposed ? "warnc" : ""}">${d.stats.proposed}</b><small>предложени правила</small></div>`;
    $("#mm-prop", el).innerHTML = d.proposed.length ? `<section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">NEW</span><h2>ПРЕДЛОЖЕНИ ПРАВИЛА</h2></header>${d.proposed.map((m) => `<div class="dcn-card high" data-id="${m.id}"><div class="ln-head"><span class="tag warn">${esc(d.kinds[m.kind])}</span><b>${esc(m.title)}</b><span class="note">${esc(m.source)} · ${fmt.dt(m.created_at)}</span></div><div class="dcn-body">${esc(m.content).replace(/\n/g, "<br>")}</div><div class="note">Правилото е насока за агентите. Не дава права и не сменя лимити — тях ги пазят Autopilot и рисковият модул.</div><div class="row-flex" style="gap:6px"><button class="btn primary small" data-act="yes">✓ ПРИЕМИ</button><button class="btn small" data-act="no">✕ ОТХВЪРЛИ</button></div></div>`).join("")}</section>` : "";
    $("#mm-list", el).innerHTML = d.items.length ? d.items.map((m) => `<div class="dcn-card" data-id="${m.id}">
      <div class="ln-head"><span class="tag ${KIND_CLS[m.kind] ?? ""}">${esc(d.kinds[m.kind] || m.kind)}</span>${m.pinned ? '<span class="tag ok">📌</span>' : ""}<b>${esc(m.title)}</b><span class="note">${esc(scopeLabel(m.scope))} · ${esc(m.source)} · увереност ${Math.round(m.confidence * 100)}% · v${m.version} · ${fmt.dt(m.updated_at)}${m.uses ? ` · ползван ${m.uses}×` : ""}</span></div>
      <div class="dcn-body">${esc(m.content).replace(/\n/g, "<br>")}</div>
      ${m.tags.length ? `<div class="note">${m.tags.map((t) => `#${esc(t)}`).join(" ")}</div>` : ""}
      <div class="row-flex" style="gap:4px"><button class="chip" data-act="edit">✎ РЕДАКТИРАЙ</button>${m.history.length ? `<button class="chip" data-act="hist">⟲ ИСТОРИЯ (${m.history.length})</button>` : ""}<button class="chip" data-act="pin">${m.pinned ? "ОТКАЧИ" : "📌 ЗАКАЧИ"}</button><button class="chip" data-act="arch">${m.status === "archived" ? "↺ ВЪРНИ" : "🗄 АРХИВИРАЙ"}</button><button class="chip" data-act="del">✕ ИЗТРИЙ</button></div>
      <div class="mm-hist"></div></div>`).join("") : `<p class="note">${q ? "Нищо не е намерено." : "Няма записи."}</p>`;
  },
  form(el, m) {
    const d = this.d;
    const kinds = Object.entries(d.kinds);
    $("#mm-form", el).innerHTML = `<section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">${m ? "EDIT" : "NEW"}</span><h2>${m ? "РЕДАКЦИЯ" : "НОВ ЗАПИС"}</h2></header><div class="form-grid">
      <div class="field"><label>Вид</label><select id="mf-kind" ${m ? "disabled" : ""}>${kinds.map(([k, v]) => `<option value="${k}" ${m?.kind === k ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
      <div class="field"><label>Обхват</label><input id="mf-scope" value="${esc(m?.scope || "global")}" ${m ? "disabled" : ""} placeholder="global · dept:commerce · agent:&lt;id&gt;" /></div>
      <div class="field full"><label>Заглавие</label><input id="mf-title" maxlength="160" value="${esc(m?.title || "")}" /></div>
      <div class="field full"><label>Съдържание</label><textarea id="mf-content" rows="4" maxlength="4000">${esc(m?.content || "")}</textarea></div>
      <div class="field"><label>Етикети (със запетая)</label><input id="mf-tags" value="${esc((m?.tags || []).join(", "))}" /></div>
      <div class="field"><label>Увереност (0–100%)</label><input id="mf-conf" type="number" min="0" max="100" value="${Math.round((m?.confidence ?? 0.9) * 100)}" /></div>
    </div><div class="row-flex" style="gap:6px;margin-top:10px"><button class="btn primary small" id="mf-save">ЗАПАЗИ</button><button class="btn small" id="mf-cancel">ОТКАЗ</button></div></section>`;
    $("#mf-cancel", el).addEventListener("click", () => ($("#mm-form", el).innerHTML = ""));
    $("#mf-save", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const body = { title: $("#mf-title", el).value.trim(), content: $("#mf-content", el).value.trim(), tags: $("#mf-tags", el).value.split(",").map((x) => x.trim()).filter(Boolean), confidence: Math.max(0, Math.min(100, +$("#mf-conf", el).value)) / 100 };
        if (m) await api(`/memory/${m.id}`, { method: "PATCH", body });
        else await api("/memory", { method: "POST", body: { ...body, kind: $("#mf-kind", el).value, scope: $("#mf-scope", el).value.trim() || "global" } });
        toast("Записано в паметта.", "ok");
        $("#mm-form", el).innerHTML = "";
        this.refresh(el);
      }),
    );
    $("#mm-form", el).scrollIntoView({ behavior: "smooth", block: "start" });
  },
  async onClick(el, e) {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const card = b.closest("[data-id]"), id = card.dataset.id;
    const m = this.d.items.find((x) => x.id === id) || this.d.proposed.find((x) => x.id === id);
    if (b.dataset.act === "edit") return this.form(el, m);
    if (b.dataset.act === "hist") {
      $(".mm-hist", card).innerHTML = `<div class="list">${[...m.history].reverse().map((h) => `<div class="item"><div class="head"><span class="note">${fmt.dt(h.at)} · ${esc(h.by)}${h.confidence != null ? ` · увереност ${Math.round(h.confidence * 100)}%` : ""}${h.decision ? ` · решение ${esc(h.decision)}` : ""}</span></div>${h.content ? `<div class="sub">${esc(h.content)}</div>` : ""}</div>`).join("")}</div>`;
      return;
    }
    await withBusy(b, async () => {
      if (b.dataset.act === "yes" || b.dataset.act === "no") await api(`/memory/${id}/decide`, { method: "POST", body: { approve: b.dataset.act === "yes" } });
      else if (b.dataset.act === "pin") await api(`/memory/${id}`, { method: "PATCH", body: { pinned: !m.pinned } });
      else if (b.dataset.act === "arch") await api(`/memory/${id}/archive`, { method: "POST", body: { restore: m.status === "archived" } });
      else if (b.dataset.act === "del") {
        if (!confirm(`Да изтрия ли завинаги „${m.title}“? (Архивирането е обратимо, изтриването — не.)`)) return;
        await api(`/memory/${id}`, { method: "DELETE" });
      }
      toast("Готово.", "ok");
    });
    this.refresh(el);
  },
};
