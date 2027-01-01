// Jarvis › Решения (Decision Center): questions, choices, consultations, warnings and approvals — one inbox.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const PRIO = { critical: ["СПЕШНО", "err"], high: ["важно", "warn"], normal: ["", ""], low: ["", ""] };

export const decisions = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Решения</h1><p>Всичко, за което NEXORA те пита: въпроси от мисиите, избор между варианти, мнение, нужна информация, предупреждения и разрешения за действия. Отговорът се записва и работата, която го чака, продължава сама. Може да отговаряш и от Telegram с <code>/reshi &lt;код&gt; &lt;номер или текст&gt;</code>.</p></div></div>
      <div id="dc-open"></div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">LOG</span><h2>ОТГОВОРЕНИ</h2></header><div id="dc-recent"></div></section>`;
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  async refresh(el) {
    const d = await api("/decisions");
    this.d = d;
    const card = (x) => `<div class="dcn-card ${x.priority}" data-id="${x.id}">
      <div class="ln-head"><span class="tag ${x.kind === "alert" ? "err" : x.kind === "warning" ? "warn" : ""}">${esc(d.kinds[x.kind] || x.kind)}</span>${PRIO[x.priority][0] ? `<span class="tag ${PRIO[x.priority][1]}">${PRIO[x.priority][0]}</span>` : ""}<b>${esc(x.title)}</b><span class="note">${esc(x.agent || "")} · ${fmt.dt(x.created_at)} · код ${x.code}${x.status === "postponed" ? ` · отложено до ${fmt.dt(x.postponed_until)}` : ""}</span></div>
      ${x.body ? `<div class="dcn-body">${esc(x.body).replace(/\n/g, "<br>")}</div>` : ""}
      ${x.notes.length ? `<div class="dcn-notes">${x.notes.map((n) => `<div><span class="note">${fmt.dt(n.at)}</span> ${esc(n.text)}</div>`).join("")}</div>` : ""}
      ${x.options.length ? `<div class="dcn-opts">${x.options.map((o) => `<button class="btn small" data-act="opt" data-opt="${esc(o.id)}">${esc(o.label)}</button>`).join("")}</div>` : ""}
      ${x.allowText || !x.options.length ? `<div class="row-flex" style="gap:6px;margin-top:6px"><input class="dcn-text" placeholder="${x.options.length ? "или напиши свой отговор" : "твоят отговор"}" maxlength="2000" /><button class="btn primary small" data-act="text">ОТГОВОРИ</button></div>` : ""}
      <div class="row-flex" style="gap:4px;margin-top:6px"><button class="chip" data-act="more">? ОЩЕ ИНФОРМАЦИЯ</button><button class="chip" data-act="later">⏱ ОТЛОЖИ 1 ДЕН</button><button class="chip" data-act="dismiss">✕ ЗАТВОРИ</button></div>
    </div>`;
    const appr = d.approvals.map((a) => `<div class="dcn-card approval"><div class="ln-head"><span class="tag warn">${esc(d.kinds.approval)}</span><b>${esc(a.title)}</b><span class="note">${esc(a.requested_by || "")} · ${fmt.dt(a.created_at)}</span></div><div class="note">${esc(a.details?.reason || "")}</div><div class="row-flex" style="gap:6px;margin-top:6px"><button class="btn primary small" data-appr="${a.id}" data-ok="1">✓ ОДОБРИ</button><button class="btn small" data-appr="${a.id}" data-ok="0">✕ ОТКАЖИ</button></div></div>`).join("");
    $("#dc-open", el).innerHTML = d.open.length || d.approvals.length ? `${d.open.map(card).join("")}${appr}` : `<p class="note">Нищо не чака твоето решение. 🎉</p>`;
    $("#dc-recent", el).innerHTML = d.recent.length ? `<div class="list">${d.recent.map((x) => `<div class="item"><div class="head"><b>${esc(x.title)}</b><span class="note">${fmt.dt(x.updated_at)}</span></div><div class="sub">${x.status === "dismissed" ? "затворено без отговор" : `→ ${esc(x.answer?.label || "")} ${esc(x.answer?.text || "")}`} · ${esc(x.answer?.by || "")}</div></div>`).join("")}</div>` : `<p class="note">—</p>`;
  },
  async onClick(el, e) {
    const ap = e.target.closest("[data-appr]");
    if (ap) {
      await withBusy(ap, () => api(`/autopilot/approvals/${ap.dataset.appr}`, { method: "POST", body: { approve: ap.dataset.ok === "1" } }));
      return this.refresh(el);
    }
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const card = b.closest("[data-id]"), id = card.dataset.id;
    await withBusy(b, async () => {
      if (b.dataset.act === "opt") await api(`/decisions/${id}/answer`, { method: "POST", body: { option: b.dataset.opt, text: card.querySelector(".dcn-text")?.value || "" } });
      else if (b.dataset.act === "text") {
        const text = card.querySelector(".dcn-text").value.trim();
        if (!text) throw new Error("Напиши отговор.");
        await api(`/decisions/${id}/answer`, { method: "POST", body: { text } });
      } else if (b.dataset.act === "more") {
        const q = prompt("Какво искаш да знаеш? (може и празно)") ?? null;
        if (q === null) return;
        await api(`/decisions/${id}/more`, { method: "POST", body: { question: q } });
        toast("Поисках обяснение — ще се появи под въпроса.", "info");
      } else if (b.dataset.act === "later") await api(`/decisions/${id}/postpone`, { method: "POST", body: { hours: 24 } });
      else if (b.dataset.act === "dismiss") {
        if (!confirm("Да затворя ли въпроса без отговор? Стъпката, която го чака, ще бъде пропусната.")) return;
        await api(`/decisions/${id}/dismiss`, { method: "POST" });
      }
      toast("Записано.", "ok");
    });
    setTimeout(() => this.refresh(el), 400);
  },
};
