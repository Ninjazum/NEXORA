// Business › LeadPilot: your SaaS clients — create a workspace (first user gets a one-time password), suspend,
// users, form key, results per client, and the e-mail transport status.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

export const leadpilot = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>LeadPilot · клиенти</h1><p>Всяка клиентска фирма получава <b>отделно пространство</b>: свои потребители, запитвания, база знания, настройки и дневник. Клиентите влизат в <a href="/portal/" target="_blank">клиентския портал</a> (<code>/portal</code>) и <b>нямат достъп</b> до твоя Command Center или до други клиенти. Всеки отговор към клиент на клиента се изпраща само след одобрение. AI вижда запитванията без име, имейл и телефон.</p></div></div>
      <div class="kpis" id="lp-kpis"></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">NEW</span><h2>НОВ КЛИЕНТ</h2></header><div class="form-grid">
          <div class="field"><label>Фирма</label><input id="lp-name" maxlength="80" /></div>
          <div class="field"><label>Имейл на собственика</label><input id="lp-email" type="email" maxlength="160" /></div>
          <div class="field"><label>Име на собственика</label><input id="lp-owner" maxlength="80" /></div>
          <div class="field" style="align-self:end"><button class="btn primary small" id="lp-create">+ СЪЗДАЙ</button></div></div><div id="lp-new"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">MAIL</span><h2>ИМЕЙЛ</h2></header><div id="lp-mail"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">LIST</span><h2>КЛИЕНТИ</h2></header><div id="lp-list"></div></section>`;
    $("#lp-create", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const r = await api("/leadpilot/tenants", { method: "POST", body: { name: $("#lp-name", el).value.trim(), ownerEmail: $("#lp-email", el).value.trim(), ownerName: $("#lp-owner", el).value.trim() } });
        $("#lp-new", el).innerHTML = this.passBox(r.user.email, r.tempPassword);
        for (const id of ["#lp-name", "#lp-email", "#lp-owner"]) $(id, el).value = "";
        this.refresh(el);
      }),
    );
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  passBox: (email, pw) => `<div class="dcn-card high" style="margin-top:8px"><b>Временна парола за ${esc(email)}</b><div class="row-flex" style="gap:6px"><code style="font-size:15px">${esc(pw)}</code></div><div class="note">Показва се само сега. Предай я лично или по сигурен канал; при първия вход клиентът сменя паролата. Вход: <code>${esc(location.origin)}/portal/</code></div></div>`,
  async refresh(el) {
    const d = await api("/leadpilot");
    this.d = d;
    const sum = (k) => d.tenants.reduce((a, t) => a + (t.stats[k] || 0), 0);
    $("#lp-kpis", el).innerHTML = `<div class="kpi"><span>Клиенти</span><b>${d.tenants.filter((t) => t.status === "active").length}</b><small>${d.tenants.filter((t) => t.status !== "active").length} спрени</small></div><div class="kpi"><span>Запитвания (30 дни)</span><b>${sum("total")}</b><small>${sum("awaiting")} чакат одобрение</small></div><div class="kpi"><span>Отговорени</span><b>${sum("replied")}</b><small>${sum("won")} спечелени</small></div><div class="kpi"><span>Публичен адрес</span><b class="${d.publicUrl ? "pos" : "warnc"}">${d.publicUrl ? "ДА" : "НЕ"}</b><small>${d.publicUrl ? esc(d.publicUrl) : "формата работи само на този компютър"}</small></div>`;
    $("#lp-mail", el).innerHTML = `${d.mail.configured ? `<p><span class="tag ok">настроен</span> ${esc(d.mail.transport)} · от ${esc(d.mail.from || "—")}</p>` : `<p><span class="tag warn">не е настроен</span> ${esc(d.mail.note)}</p>`}<div class="row-flex" style="gap:6px"><input id="lp-testto" type="email" placeholder="твоят имейл" /><button class="btn small" data-act="test" ${d.mail.configured ? "" : "disabled"}>ТЕСТ</button></div><p class="note">Без имейл доставчик клиентите виждат и редактират черновите, но изпращането е изключено.</p>`;
    $("#lp-list", el).innerHTML = d.tenants.length ? d.tenants.map((t) => `<div class="dcn-card" data-id="${t.id}"><div class="ln-head"><b>${esc(t.name)}</b><span class="tag ${t.status === "active" ? "ok" : "err"}">${t.status === "active" ? "активен" : "спрян"}</span><span class="note">от ${fmt.dt(t.created_at)} · ${t.users} потребители</span></div>
      <div class="note">30 дни: ${t.stats.total} запитвания · ${t.stats.replied} отговорени · ${t.stats.awaiting} чакат · спечелени ${t.stats.won}${t.stats.medianResponseMin != null ? ` · отговор за ${t.stats.medianResponseMin} мин. (медиана)` : ""}</div>
      <div class="note">Форма: <a href="/lp/v1/form/${esc(t.formKey)}" target="_blank">преглед</a> · ключ <code>${esc(t.formKey.slice(0, 6))}…</code></div>
      <div class="row-flex" style="gap:4px;margin-top:4px"><button class="chip" data-act="users">☺ ПОТРЕБИТЕЛИ</button><button class="chip" data-act="rotate">↻ НОВ КЛЮЧ НА ФОРМАТА</button><button class="chip" data-act="toggle">${t.status === "active" ? "⏸ СПРИ" : "▶ ПУСНИ"}</button><button class="chip" data-act="export">⇩ ИЗНОС НА ДАННИТЕ</button><button class="chip" data-act="erase">✕ ИЗТРИЙ ДАННИ НА КОНТАКТ</button><button class="chip" data-act="retention">⏳ СРОК: ${t.settings.retentionDays ? `${t.settings.retentionDays} дни` : "без"}</button><button class="chip" data-act="delete">🗑 ИЗТРИЙ КЛИЕНТА</button></div><div class="lp-users"></div></div>`).join("") : `<p class="note">Още няма клиенти.</p>`;
  },
  async onClick(el, e) {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const card = b.closest("[data-id]"), id = card?.dataset.id;
    const t = this.d?.tenants.find((x) => x.id === id);
    await withBusy(b, async () => {
      if (b.dataset.act === "test") {
        const m = await api("/leadpilot/mail/test", { method: "POST", body: { to: $("#lp-testto", el).value.trim() } });
        toast(m.status === "sent" ? "Тестовият имейл е изпратен." : m.status === "simulated" ? "Симулация: имейлът НЕ е изпратен (тестов транспорт)." : `Не е изпратен: ${m.error || m.status}`, m.status === "sent" ? "ok" : m.status === "simulated" ? "warn" : "err");
      } else if (b.dataset.act === "toggle") {
        if (t.status === "active" && !confirm(`Да спра ли „${t.name}“? Потребителите излизат веднага и формата спира да приема запитвания.`)) return;
        await api(`/leadpilot/tenants/${id}`, { method: "PATCH", body: { status: t.status === "active" ? "suspended" : "active" } });
        this.refresh(el);
      } else if (b.dataset.act === "export") {
        const data = await api(`/leadpilot/tenants/${id}/export`);
        const a = document.createElement("a");
        a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
        a.download = `leadpilot-${t.name.replace(/[^\p{L}\p{N}]+/gu, "-")}-${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        toast(`Изнесени: ${data.inquiries.length} запитвания, ${data.messages.length} съобщения.`, "ok");
      } else if (b.dataset.act === "erase") {
        const email = prompt("Имейл на крайния клиент, чиито данни да се изтрият (запитвания и съобщения). Адресът остава в списъка за отказ, за да не му се пише повече:");
        if (!email) return;
        const r = await api(`/leadpilot/tenants/${id}/erase`, { method: "POST", body: { email } });
        toast(`Изтрити: ${r.inquiries} запитвания, ${r.messages} съобщения.`, "ok");
        this.refresh(el);
      } else if (b.dataset.act === "retention") {
        const v = prompt("След колко дни запитванията (и съобщенията към тях) да се изтриват автоматично? 0 = пазят се, докато не ги изтриеш.", String(t.settings.retentionDays || 0));
        if (v == null) return;
        await api(`/leadpilot/tenants/${id}`, { method: "PATCH", body: { settings: { retentionDays: Math.max(0, Math.round(Number(v) || 0)) } } });
        toast("Срокът е запазен. Проверява се веднъж на ден.", "ok");
        this.refresh(el);
      } else if (b.dataset.act === "delete") {
        const name = prompt(`НЕОБРАТИМО: изтрива клиента „${t.name}“ с всичките му потребители, запитвания, база знания, съобщения и одит. Абонаментите остават в счетоводството без връзка с клиента.\n\nНапиши точното име на клиента, за да потвърдиш:`);
        if (name == null) return;
        const r = await api(`/leadpilot/tenants/${id}/delete`, { method: "POST", body: { confirmName: name } });
        toast(`Клиентът „${r.deleted}“ е изтрит (${r.counts.inquiries} запитвания).`, "ok");
        this.refresh(el);
      } else if (b.dataset.act === "rotate") {
        if (!confirm("Нов ключ: старата форма на сайта спира да работи, докато клиентът не сложи новия код. Продължаваш ли?")) return;
        await api(`/leadpilot/tenants/${id}/rotate`, { method: "POST" });
        this.refresh(el);
      } else if (b.dataset.act === "users") {
        const users = await api(`/leadpilot/tenants/${id}/users`);
        $(".lp-users", card).innerHTML = `<div class="list" style="margin-top:6px">${users.map((u) => `<div class="item"><b>${esc(u.name)}</b> <span class="note">${esc(u.email)} · ${u.role === "owner" ? "собственик" : "служител"} · ${u.last_login ? `влизал ${fmt.dt(u.last_login)}` : "не е влизал"}</span> <button class="chip" data-act="reset" data-uid="${u.id}">нова временна парола</button></div>`).join("")}</div><div class="lp-pass"></div>`;
      } else if (b.dataset.act === "reset") {
        if (!confirm("Нова временна парола? Старата спира да работи и потребителят излиза.")) return;
        const r = await api(`/leadpilot/tenants/${id}/users/${b.dataset.uid}/reset`, { method: "POST" });
        $(".lp-pass", card).innerHTML = this.passBox("потребителя", r.tempPassword);
      }
    });
  },
};
