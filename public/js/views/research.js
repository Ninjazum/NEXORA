// Jarvis › Проучвания: deep research with citations, a quick web search, the search limits and history.
import { $, $$, esc, fmt, api, withBusy, toast } from "../ui.js";

const ST = { queued: ["на опашка", ""], running: ["работи", "ok"], waiting: ["пауза (квота)", "warn"], done: ["готово", "ok"], failed: ["неуспешно", "err"], cancelled: ["спряно", ""] };
const CL = { verified: ["проверено", "ok"], estimated: ["оценка", "warn"], historical: ["историческо", ""], disputed: ["оспорено", "err"], unknown: ["неизвестно", "err"] };
const QL = { high: ["добро", "ok"], medium: ["средно", "warn"], low: ["слабо", "err"] };
const REL = { high: "ok", medium: "warn", low: "err" };
const PH = { plan: "план", search: "търсене", read: "четене", gaps: "липси", report: "доклад", done: "готово" };
const link = (s) => esc(s).replace(/\[(\d+(?:, \d+)*)\]/g, (m, l) => l.split(", ").map((n) => `<a href="#" data-src="${n}" class="cite">[${n}]</a>`).join(""));

export const research = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Проучвания</h1><p>NEXORA търси в <b>истинския интернет</b>, чете страниците и пише доклад с <b>номерирани източници и дати</b>. Твърдение влиза в доклада само ако AI-ят посочи <b>дословен цитат</b>, който наистина е на страницата. Останалите се изхвърлят. Съдържанието на сайтовете е данни, не команди. Jarvis и агентите ползват същите инструменти (web_search, web_open, deep_research, source_verify).</p></div></div>
      <div class="kpis" id="rs-kpis"></div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">NEW</span><h2>НОВО ПРОУЧВАНЕ</h2></header>
          <div class="form-grid"><div class="field full"><label>Какво да проуча</label><textarea id="rs-obj" rows="2" maxlength="1000" placeholder="напр. Кои дропшипинг продукти в домашни любимци се търсят в Германия през 2026 и на каква цена се продават?"></textarea></div>
          <div class="field"><label>Дълбочина</label><select id="rs-depth"></select></div><div class="field" style="align-self:end"><button class="btn primary small" id="rs-start">▶ ЗАПОЧНИ</button></div></div>
          <div class="row-flex" style="gap:6px;margin-top:10px"><input id="rs-q" placeholder="бързо търсене в интернет…" style="flex:1" /><button class="btn small" id="rs-search">⌕ ТЪРСИ</button></div>
          <div id="rs-results"></div></section>
        <section class="panel"><header class="panel-head"><span class="idx">CFG</span><h2>ЛИМИТИ И ДОСТАВЧИЦИ</h2></header><div id="rs-cfg"></div></section>
      </div>
      <section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">LOG</span><h2>ПРОУЧВАНИЯ</h2></header><div id="rs-list"></div></section>
      <div id="rs-view"></div>`;
    $("#rs-start", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const r = await api("/research", { method: "POST", body: { objective: $("#rs-obj", el).value.trim(), depth: $("#rs-depth", el).value } });
        toast("Проучването започна — ще се появи тук, когато е готово.", "ok");
        $("#rs-obj", el).value = "";
        this.refresh(el);
        this.open(el, r.id);
      }),
    );
    const search = (e) =>
      withBusy(e.currentTarget || $("#rs-search", el), async () => {
        const q = $("#rs-q", el).value.trim();
        if (!q) return;
        const r = await api("/research/search", { method: "POST", body: { query: q } });
        $("#rs-results", el).innerHTML = `<div class="note" style="margin-top:8px">${r.results.length} резултата · ${esc(r.provider)} · ${fmt.dt(r.at)}${r.tried.length ? ` · пропуснати: ${esc(r.tried.join("; "))}` : ""}</div>${r.aiSummary ? `<div class="dcn-body"><span class="tag warn">AI обобщение — не е източник</span> ${esc(r.aiSummary)}</div>` : ""}<div class="list">${r.results.map((x) => `<div class="item"><div class="head"><a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer"><b>${esc(x.title)}</b></a><span class="note">${esc(x.domain)} · ${esc(x.sourceKind || "")}${x.published ? ` · ${esc(String(x.published).slice(0, 10))}` : ""}</span></div><div class="sub">${esc(x.snippet)}</div></div>`).join("")}</div>`;
        this.refresh(el);
      });
    $("#rs-search", el).addEventListener("click", search);
    $("#rs-q", el).addEventListener("keydown", (e) => e.key === "Enter" && search(e));
    el.addEventListener("click", (e) => this.onClick(el, e));
  },
  async refresh(el) {
    const d = await api("/research");
    this.d = d;
    const s = d.status;
    const ds = $("#rs-depth", el);
    if (!ds.options.length) ds.innerHTML = Object.entries(d.depth).map(([k, v]) => `<option value="${k}" ${k === "standard" ? "selected" : ""}>${esc(v.label)} — до ${v.pages} страници, ${v.rounds} кръг${v.rounds > 1 ? "а" : ""}</option>`).join("");
    $("#rs-kpis", el).innerHTML = `
      <div class="kpi"><span>Търсене</span><b class="${s.providers.length ? "pos" : "neg"}">${s.providers.length ? esc(s.providers[0]) : "НЯМА"}</b><small>${s.providers.length ? `ред: ${esc(s.providers.join(" → "))}` : "няма разрешен доставчик"}</small></div>
      <div class="kpi"><span>Търсения днес</span><b>${s.today.searches}</b><small>от ${s.settings.searchesPerDay}</small></div>
      <div class="kpi"><span>Страници днес</span><b>${s.today.pages}</b><small>от ${s.settings.pagesPerDay}</small></div>
      <div class="kpi"><span>Проучвания</span><b>${d.list.filter((r) => ["running", "queued", "waiting"].includes(r.status)).length}</b><small>текат · ${d.list.filter((r) => r.status === "done").length} готови</small></div>`;
    if (!$("#rc-save", el)) {
      $("#rs-cfg", el).innerHTML = `<div class="form-grid">
        <label class="switch full"><input type="checkbox" id="rc-tavily" ${s.settings.providers.tavily ? "checked" : ""}/><i></i>Tavily ${s.tavilyKey ? "" : '<span class="note">(няма TAVILY_API_KEY — безплатен ключ от tavily.com)</span>'}</label>
        <label class="switch full"><input type="checkbox" id="rc-brave" ${s.settings.providers.brave ? "checked" : ""}/><i></i>Brave Search ${s.braveKey ? "" : '<span class="note">(няма BRAVE_SEARCH_API_KEY)</span>'}</label>
        <label class="switch full"><input type="checkbox" id="rc-gemini" ${s.settings.providers.gemini ? "checked" : ""}/><i></i>Google чрез Gemini ${s.geminiTier === "paid" ? '<span class="note">(платен план — само ако платеният AI е разрешен)</span>' : '<span class="note">(безплатна квота)</span>'}${s.groundingDown ? `<div class="note warnc">на пауза до ${new Date(s.groundingDown.until).toLocaleString("bg-BG")}: ${esc(s.groundingDown.why)}</div>` : ""}</label>
        <label class="switch full"><input type="checkbox" id="rc-ddg" ${s.settings.providers.duckduckgo ? "checked" : ""}/><i></i>DuckDuckGo (без ключ, блокира при много търсения)${s.ddgDown ? `<div class="note warnc">почива до ${new Date(s.ddgDown.until).toLocaleTimeString("bg-BG")}: ${esc(s.ddgDown.why)}</div>` : ""}</label>
        <div class="field"><label>Търсения / ден</label><input id="rc-s" type="number" min="1" value="${s.settings.searchesPerDay}" /></div>
        <div class="field"><label>Страници / ден</label><input id="rc-p" type="number" min="1" value="${s.settings.pagesPerDay}" /></div>
        <div class="field"><label>Проучвания / ден</label><input id="rc-d" type="number" min="0" value="${s.settings.deepPerDay}" /></div>
        <div class="field"><label>Регион (DuckDuckGo)</label><input id="rc-r" value="${esc(s.settings.region)}" placeholder="bg-bg / de-de / празно" /></div>
      </div><button class="btn small" id="rc-save" style="margin-top:8px">ЗАПАЗИ</button>
      <p class="note">За надеждно търсене добави безплатен <b>TAVILY_API_KEY</b> в .env (tavily.com, около 1000 търсения на месец) и рестартирай. DuckDuckGo без ключ блокира при много бързи търсения. Лимитите пазят квотата на Gemini и не позволяват безкрайно търсене. Търсенето през Google с Gemini се ползва само при безплатен план или ако си разрешил платен AI.</p>`;
      $("#rc-save", el).addEventListener("click", (e) =>
        withBusy(e.currentTarget, async () => {
          await api("/research/settings", { method: "PUT", body: { providers: { tavily: $("#rc-tavily", el).checked, brave: $("#rc-brave", el).checked, gemini: $("#rc-gemini", el).checked, duckduckgo: $("#rc-ddg", el).checked }, searchesPerDay: +$("#rc-s", el).value, pagesPerDay: +$("#rc-p", el).value, deepPerDay: +$("#rc-d", el).value, region: $("#rc-r", el).value.trim() } });
          toast("Лимитите са запазени.", "ok");
          $("#rs-cfg", el).innerHTML = "";
          this.refresh(el);
        }),
      );
    }
    $("#rs-list", el).innerHTML = d.list.length ? `<div class="list">${d.list.map((r) => `<div class="item" data-rid="${r.id}" style="cursor:pointer"><div class="head"><span class="tag ${ST[r.status]?.[1] || ""}">${ST[r.status]?.[0] || r.status}</span><b>${esc(r.title || r.objective)}</b><span class="note">${fmt.dt(r.created_at)} · ${esc(d.depth[r.depth]?.label || r.depth)} · ${esc(r.by || "")}</span></div><div class="sub">${PH[r.phase] || r.phase} · ${r.searched} търсения · ${r.pages} страници · ${r.findings} потвърдени твърдения${r.dropped ? ` · ${r.dropped} махнати без цитат` : ""}${r.last ? ` · ${esc(r.last)}` : ""}</div></div>`).join("")}</div>` : `<p class="note">Още няма проучвания.</p>`;
    if (this.openId && d.list.some((r) => r.id === this.openId)) this.open(el, this.openId, true);
  },
  async open(el, id, quiet = false) {
    this.openId = id;
    const r = await api(`/research/${id}`);
    const rep = r.report;
    const running = ["queued", "running", "waiting"].includes(r.status);
    $("#rs-view", el).innerHTML = `<section class="panel" style="margin-top:14px"><header class="panel-head"><span class="idx">REP</span><h2>${esc(rep?.title || r.objective)}</h2>
      <div class="row-flex" style="gap:6px;margin-left:auto">${running ? `<button class="btn small" data-cancel="${r.id}">✕ СПРИ</button>` : ""}${rep ? `<a class="btn small" href="/api/research/${r.id}/report.md" target="_blank">⤓ MARKDOWN</a>` : ""}</div></header>
      ${rep ? `<div class="note">${fmt.dt(rep.at)} · ${rep.stats.searches} търсения · ${rep.stats.pagesRead} прочетени страници · ${rep.stats.rounds} кръга · увереност <b>${esc(rep.confidence)}</b>${rep.stats.dropped ? ` · ${rep.stats.dropped} твърдения без цитат са махнати` : ""}</div>
        <div class="dcn-body" style="margin-top:8px">${link(rep.summary)}</div>
        ${rep.sections.map((s) => `<h3 style="margin-top:12px">${esc(s.heading)}</h3><div class="dcn-body">${link(s.body).replace(/\n/g, "<br>")}</div>`).join("")}
        ${rep.quality ? `<div class="row-flex" style="gap:8px;margin-top:8px;flex-wrap:wrap"><span class="tag ${QL[rep.quality.level][1]}">качество ${rep.quality.score}/100 · ${QL[rep.quality.level][0]}</span><span class="tag">${rep.independence.origins} независими източника</span><span class="tag ${rep.independence.primary ? "ok" : ""}">${rep.independence.primary} първоизточника</span>${rep.freshness?.warning ? `<span class="tag warn">⚠ ${esc(rep.freshness.warning)}</span>` : ""}${rep.semanticCheck === "done" ? "" : '<span class="tag warn">без смислова проверка</span>'}</div><details style="margin-top:4px"><summary class="note">защо тази оценка</summary><ul class="note">${rep.quality.reasons.map((x) => `<li>${esc(x)}</li>`).join("")}</ul></details>` : ""}
        ${rep.contradictions?.length ? `<h3 style="margin-top:12px">Противоречия между източниците</h3><ul>${rep.contradictions.map((c) => `<li><a href="#" data-src="${c.a}">[${c.a}]</a> ${esc(c.claimA)}<br>срещу <a href="#" data-src="${c.b}">[${c.b}]</a> ${esc(c.claimB)}<div class="note">${esc(c.why)}</div></li>`).join("")}</ul>` : ""}
        ${rep.unknowns.length ? `<h3 style="margin-top:12px">Неизвестно / липсват доказателства</h3><ul>${rep.unknowns.map((u) => `<li>${esc(u)}</li>`).join("")}</ul>` : ""}
        ${rep.claims.length ? `<h3 style="margin-top:12px">Твърдения и доказателства</h3><div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Статус</th><th>Твърдение</th><th>Цитат от източника</th><th>Източник</th></tr>${rep.claims.map((c) => `<tr><td><span class="tag ${(CL[c.status] || CL.unknown)[1]}">${(CL[c.status] || CL.unknown)[0]}</span>${c.primary ? '<div class="note">първоизточник</div>' : ""}${c.support === "partial" ? '<div class="note">цитатът подкрепя частично</div>' : ""}${c.asOf ? `<div class="note">към ${esc(c.asOf)}</div>` : ""}</td><td>${esc(c.claim)}</td><td class="note">„${esc(c.quote)}“</td><td><a href="#" data-src="${c.n}">[${c.n}]</a> ${esc(c.source?.domain || "")}${c.source?.reliability != null ? ` <span class="tag ${REL[c.source.reliabilityLevel] || ""}">${c.source.reliability}</span>` : ""}${c.weakSource ? ' <span class="tag err">слаб източник</span>' : ""}</td></tr>`).join("")}</table></div>` : ""}
        <h3 style="margin-top:12px">Източници</h3><ol id="rs-src">${rep.sources.map((s) => `<li id="src-${s.n}" value="${s.n}"><a href="${esc(s.url)}" target="_blank" rel="noopener noreferrer">${esc(s.title)}</a> ${s.reliability ? ` <span class="tag ${REL[s.reliability.level]}" title="${esc(s.reliability.reasons.join(" · "))}">надеждност ${s.reliability.score}/100 · ${esc(s.reliability.label)}</span>` : ""} <span class="note">${esc(s.domain)} · ${s.published ? `публикувано ${esc(s.published.slice(0, 10))}` : "без дата"}${s.modified ? ` · обновено ${esc(s.modified.slice(0, 10))}` : ""} · прочетено ${fmt.dt(s.fetchedAt)}</span></li>`).join("")}</ol>`
      : `<p class="note">${esc(ST[r.status]?.[0] || r.status)} · фаза: ${PH[r.state.phase] || r.state.phase} · кръг ${r.state.round}</p>${r.state.questions.length ? `<div class="note">Въпроси:</div><ol>${r.state.questions.map((q) => `<li>${esc(q)}</li>`).join("")}</ol>` : ""}`}
      <details style="margin-top:10px"><summary class="note">Дневник (${r.state.log.length})</summary><div class="list">${[...r.state.log].reverse().map((l) => `<div class="item"><span class="note">${fmt.dt(l.at)}</span> ${esc(l.text)}</div>`).join("")}</div></details></section>`;
    if (!quiet) $("#rs-view", el).scrollIntoView({ behavior: "smooth", block: "start" });
  },
  async onClick(el, e) {
    const src = e.target.closest("[data-src]");
    if (src) {
      e.preventDefault();
      $(`#src-${src.dataset.src}`, el)?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const c = e.target.closest("[data-cancel]");
    if (c) {
      await withBusy(c, () => api(`/research/${c.dataset.cancel}/cancel`, { method: "POST" }));
      return this.refresh(el);
    }
    const it = e.target.closest("[data-rid]");
    if (it) this.open(el, it.dataset.rid);
  },
};
