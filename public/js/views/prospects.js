// Lead Intelligence: find companies on the web, analyse their sites (observations vs. hypotheses), score them,
// draft a proposal and move the good ones into the CRM. NEXORA never contacts anyone from here.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const ST = { new: ["нова", ""], analyzed: ["анализирана", ""], qualified: ["подходяща", "ok"], disqualified: ["неподходяща", "err"], in_crm: ["в CRM", "ok"] };
const scoreCls = (s) => (s == null ? "" : s >= 75 ? "pos" : s >= 60 ? "warnc" : "");

export const prospects = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Lead Intelligence</h1><p>NEXORA търси фирми в интернет по бранш и град, чете сайтовете им и ги оценява за избрания бизнес. <b>Наблюдение</b> е това, което се вижда на сайта (с адреса), а <b>хипотеза</b> е възможна нужда, която трябва да се провери. Пазят се само публичните фирмени контакти от сайта им. Дубликатите, каталозите и фирмите, които вече са в CRM, се пропускат. <b>Никой не се контактува автоматично</b>: предложението е чернова за теб.</p></div></div>
      <div class="kpis" id="pi-kpis"></div>
      <section class="panel"><header class="panel-head"><span class="idx">FIND</span><h2>НАМЕРИ ФИРМИ</h2></header><div class="form-grid">
        <div class="field"><label>За бизнес</label><select id="pi-biz"></select></div>
        <div class="field"><label>Бранш</label><input id="pi-ind" placeholder="напр. климатици и отопление" maxlength="120" /></div>
        <div class="field"><label>Град</label><input id="pi-city" placeholder="напр. Пловдив" maxlength="80" /></div>
        <div class="field"><label>Държава</label><input id="pi-country" value="България" maxlength="60" /></div>
        <div class="field"><label>Брой</label><input id="pi-count" type="number" min="1" max="25" value="10" /></div>
        <div class="field" style="align-self:end"><button class="btn primary small" id="pi-find">⌕ ТЪРСИ</button></div>
      </div><div id="pi-res" class="note"></div></section>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">LIST</span><h2>ФИРМИ</h2><select id="pi-filter" style="margin-left:auto"><option value="">всички</option>${Object.entries(ST).map(([k, v]) => `<option value="${k}">${v[0]}</option>`).join("")}</select></header><div id="pi-list"></div></section>
      <div id="pi-detail"></div>`;
    $("#pi-find", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const r = await api("/prospects/discover", { method: "POST", body: { businessId: $("#pi-biz", el).value, industry: $("#pi-ind", el).value.trim(), city: $("#pi-city", el).value.trim(), country: $("#pi-country", el).value.trim(), count: Number($("#pi-count", el).value) || 10 } });
        $("#pi-res", el).textContent = `Добавени ${r.added} фирми за „${r.business}“ · пропуснати: ${r.skipped.duplicate} дубликата, ${r.skipped.directory} каталози/социални мрежи, ${r.skipped.crm} вече в CRM${r.problems.length ? ` · проблеми: ${r.problems.join("; ")}` : ""}`;
        this.refresh(el);
      }),
    );
    $("#pi-filter", el).addEventListener("change", () => this.refresh(el));
    $("#pi-biz", el).addEventListener("change", () => this.refresh(el));
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  async refresh(el) {
    const bs = $("#pi-biz", el);
    if (!bs.options.length) {
      const b = await api("/business");
      bs.innerHTML = b.list.map((x) => `<option value="${x.id}" ${x.type === "leadpilot" ? "selected" : ""}>${esc(x.name)}</option>`).join("");
    }
    const d = await api(`/prospects?${new URLSearchParams({ businessId: bs.value, status: $("#pi-filter", el).value })}`);
    this.d = d;
    $("#pi-kpis", el).innerHTML = `<div class="kpi"><span>Намерени</span><b>${d.stats.total}</b><small>${d.stats.analyzed} анализирани</small></div><div class="kpi"><span>Подходящи</span><b class="pos">${d.stats.qualified}</b><small>оценка ≥ 60</small></div><div class="kpi"><span>Висок потенциал</span><b>${d.stats.high}</b><small>оценка ≥ 75</small></div><div class="kpi"><span>В CRM</span><b>${d.stats.inCrm}</b><small>за контакт от теб</small></div>`;
    $("#pi-list", el).innerHTML = d.list.length ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Фирма</th><th>Град</th><th>Оценка</th><th>Статус</th><th></th></tr>${d.list.map((p) => `<tr data-pid="${p.id}" style="cursor:pointer"><td><b>${esc(p.name)}</b><div class="note"><a href="${esc(p.website)}" target="_blank" rel="noopener noreferrer">${esc(p.domain)}</a></div></td><td>${esc(p.city || "—")}</td><td class="num ${scoreCls(p.score)}"><b>${p.score ?? "—"}</b></td><td><span class="tag ${ST[p.status]?.[1] || ""}">${ST[p.status]?.[0] || p.status}</span></td><td class="row-flex" style="gap:4px">${p.analyzed_at ? "" : `<button class="chip" data-an="${p.id}">⌕ АНАЛИЗ</button>`}</td></tr>`).join("")}</table></div>` : `<p class="note">Още няма фирми. Потърси по бранш и град.</p>`;
    if (this.openId && d.list.some((p) => p.id === this.openId)) this.detail(el, this.openId, true);
  },
  async detail(el, id, quiet = false) {
    this.openId = id;
    const p = await api(`/prospects/${id}`);
    const a = p.analysis;
    $("#pi-detail", el).innerHTML = `<section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">CO</span><h2>${esc(p.name)}</h2><span class="note">${esc(p.industry || "")}${p.city ? ` · ${esc(p.city)}` : ""} · ${esc(p.source || "")}</span>
      <div class="row-flex" style="gap:4px;margin-left:auto"><button class="chip" data-act="analyze">⌕ ${a ? "НОВ АНАЛИЗ" : "АНАЛИЗИРАЙ САЙТА"}</button>${a ? `<button class="chip" data-act="proposal">✎ ЧЕРНОВА НА ПРЕДЛОЖЕНИЕ</button>` : ""}${p.crm_lead_id ? `<a class="chip" href="#/clients">✓ В CRM</a>` : `<button class="chip" data-act="crm">→ ДОБАВИ В CRM</button>`}<button class="chip" data-act="disq">✕ НЕПОДХОДЯЩА</button><button class="chip" data-act="del">🗑</button></div></header>
      ${a ? `<div class="grid g2">
        <div><h3>Наблюдения <span class="note">(видяно на сайта)</span></h3><ul>${a.observations.map((o) => `<li>${esc(o.text)}</li>`).join("")}</ul><div class="note">Прочетени: ${a.pages.map((x) => `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer">${esc(x.title || x.url)}</a>`).join(", ")} · ${fmt.dt(a.at)}</div>
          ${a.contacts.length ? `<h3>Публични контакти</h3><ul>${a.contacts.map((c) => `<li>${esc(c.type === "email" ? "имейл" : "телефон")}: <b>${esc(c.value)}</b> <span class="note">от ${esc(c.page)}</span></li>`).join("")}</ul>` : `<p class="note">Не открих публичен имейл или телефон на прочетените страници.</p>`}</div>
        <div><h3>Оценка: <span class="${scoreCls(p.score)}">${p.score}/100</span></h3><ul>${a.scoreBreakdown.map((s) => `<li>+${s.points} — ${esc(s.why)}</li>`).join("")}</ul>
          ${a.summary ? `<h3>Какво правят <span class="tag warn">${esc(a.summary.label)}</span></h3><div class="note">${esc(a.summary.text)}${a.summary.services.length ? `<br>Услуги: ${esc(a.summary.services.join(", "))}` : ""}</div>` : ""}
          ${a.hypotheses.length ? `<h3>Хипотези <span class="tag warn">да се проверят</span></h3><ul>${a.hypotheses.map((h) => `<li>${esc(h.text)} <span class="note">— основание: ${esc(h.basis)}</span></li>`).join("")}</ul>` : ""}
          <p class="note">${esc(a.note)}</p></div></div>` : `<p class="note">Сайтът още не е анализиран.</p>`}
      ${p.proposal ? `<h3>Чернова на предложение <span class="tag">не е изпратено</span></h3><div class="dcn-body"><b>${esc(p.proposal.subject)}</b><br><br>${esc(p.proposal.body).replace(/\n/g, "<br>")}</div><div class="row-flex" style="gap:6px;margin-top:6px"><button class="chip" data-act="copy">⧉ КОПИРАЙ</button>${p.proposal.status === "sent" ? `<span class="tag ok">изпратено до ${esc(p.proposal.to)} · ${fmt.dt(p.proposal.sentAt)}</span>` : (a?.contacts || []).filter((c) => c.type === "email").map((c) => `<button class="chip" data-act="send" data-to="${esc(c.value)}">✉ ИЗПРАТИ ДО ${esc(c.value)}</button>`).join("")}</div>` : ""}
    </section>`;
    if (!quiet) $("#pi-detail", el).scrollIntoView({ behavior: "smooth", block: "start" });
  },
  async onClick(el, e) {
    const an = e.target.closest("[data-an]");
    if (an) {
      await withBusy(an, () => api(`/prospects/${an.dataset.an}/analyze`, { method: "POST" }));
      this.openId = an.dataset.an;
      return this.refresh(el);
    }
    const row = e.target.closest("[data-pid]");
    if (row && !e.target.closest("button,a")) return this.detail(el, row.dataset.pid);
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const id = this.openId;
    if (b.dataset.act === "copy") {
      const p = await api(`/prospects/${id}`);
      await navigator.clipboard.writeText(`${p.proposal.subject}\n\n${p.proposal.body}`);
      return toast("Копирано.", "ok");
    }
    await withBusy(b, async () => {
      if (b.dataset.act === "analyze") await api(`/prospects/${id}/analyze`, { method: "POST" });
      else if (b.dataset.act === "proposal") await api(`/prospects/${id}/proposal`, { method: "POST" });
      else if (b.dataset.act === "send") {
        if (!confirm(`Да изпратя ли предложението до ${b.dataset.to}?\n\nИзпраща се веднъж; ако адресът е отказал съобщения, няма да тръгне.`)) return;
        const m = await api(`/prospects/${id}/send`, { method: "POST", body: { to: b.dataset.to } });
        toast(m.status === "sent" ? "Изпратено." : m.status === "simulated" ? "Симулация: НЕ е изпратено (тестов транспорт)." : `Не е изпратено: ${m.error || m.status}`, m.status === "sent" ? "ok" : m.status === "simulated" ? "warn" : "err");
      }
      else if (b.dataset.act === "crm") {
        const r = await api(`/prospects/${id}/crm`, { method: "POST" });
        toast(r.already ? "Фирмата вече е в CRM." : "Добавена в CRM и задача за контакт.", "ok");
      } else if (b.dataset.act === "disq") await api(`/prospects/${id}`, { method: "PATCH", body: { status: "disqualified" } });
      else if (b.dataset.act === "del") {
        if (!confirm("Да изтрия ли фирмата от списъка?")) return;
        await api(`/prospects/${id}`, { method: "DELETE" });
        this.openId = null;
        $("#pi-detail", el).innerHTML = "";
      }
    });
    this.refresh(el);
  },
};
