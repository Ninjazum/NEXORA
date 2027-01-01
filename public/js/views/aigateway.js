// Nexora › AI Gateway: which AI may answer, in what order, paid or free, quotas and today's usage.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

const MODE = { auto: "Авто: Claude → Gemini → Ollama", "gemini-first": "Gemini първо (после Ollama, Claude ако е разрешен)", "gemini-only": "Само Gemini", "claude-only": "Само Claude", "ollama-only": "Само локален модел (Ollama)" };
const NAME = { anthropic: "Claude (Anthropic)", gemini: "Gemini (Google)", ollama: "Ollama (локален)", venice: "Venice", none: "команда (без AI)" };
const PRIV = { "strict-offline": "Строго офлайн — само локален модел, без интернет инструменти", "free-only": "Само безплатни — платените спират дори при „Разреши платени“", hybrid: "Хибриден — безплатни първо, платен само като резерва", paid: "Платен разрешен (изисква „Разреши платени“)" };

export const aigateway = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>AI Gateway</h1><p>Тук се решава <b>кой AI отговаря</b> и в какъв ред. Безплатният Gemini работи <b>и при паричен бюджет 0</b>. Ограничава го само квотата на Google (заявки в минута, токени, заявки на ден), която NEXORA следи и учи от отказите. Платен доставчик се ползва <b>само ако го разрешиш</b>. Когато безплатната квота свърши, работата чака, вместо тихо да мине на платения.</p></div>
        <div class="actions"><button class="btn small" id="gw-disc">⟳ МОДЕЛИ ОТ GOOGLE</button><button class="btn primary small" id="gw-save">ЗАПАЗИ</button></div></div>
      <div class="kpis" id="gw-kpis"></div>
      <div class="grid g3">
        <section class="panel"><header class="panel-head"><span class="idx">CFG</span><h2>ПРАВИЛА</h2></header><div id="gw-cfg"></div></section>
        <section class="panel span2"><header class="panel-head"><span class="idx">GEM</span><h2>GEMINI МОДЕЛИ И КВОТА ДНЕС</h2><span class="note" id="gw-reset"></span></header><div id="gw-models"></div></section>
      </div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">SHF</span><h2>MODEL SHELF — ВСИЧКИ МОДЕЛИ</h2><span class="note" id="gw-pin"></span></header><div id="gw-shelf"></div>
          <div class="row-flex" style="gap:6px;margin-top:8px"><input id="gw-cmd" placeholder="команда: „използвай gemini …“, „офлайн режим“, „стил кратко“, „какъв модел използваш?“" style="flex:1" /><button class="btn small" id="gw-run">▶ ИЗПЪЛНИ</button></div>
          <p class="note">Същите команди работят в чата на HUD, с глас и в Telegram. Изпълняват се без AI. Платен модел или платен режим не се включват с команда.</p></section>
        <section class="panel"><header class="panel-head"><span class="idx">PER</span><h2>ЛИЧНОСТ</h2></header><div id="gw-pers"></div></section>
      </div>
      <section class="panel"><header class="panel-head"><span class="idx">RCP</span><h2>РАЗПИСКИ — КОЙ ОТГОВОРИ</h2><span class="note" id="gw-rtot"></span></header><div id="gw-rcpt"></div></section>`;
    $("#gw-run", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const r = await api("/ai/command", { method: "POST", body: { text: $("#gw-cmd", el).value } });
        toast(r.reply || "Това не е команда — питай Nexora в чата.", r.reply ? "ok" : "info");
        this.refresh(el, true);
      }),
    );
    $("#gw-pers", el).addEventListener("change", async () => {
      const v = (id) => $(id, el);
      await api("/ai/personality", { method: "PUT", body: { style: v("#pe-style").value, humor: +v("#pe-humor").value, address: v("#pe-addr").checked, voiceFriendly: v("#pe-voice").checked } });
      toast("Личността е запазена.", "ok");
    });
    $("#gw-save", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const v = (id) => $(id, el).value;
        const models = v("#gw-list").split(",").map((x) => x.trim()).filter(Boolean);
        if (v("#gw-mode") !== "gemini-only" && $("#gw-paid", el).checked && !this.s.settings.allowPaid && !confirm("Разрешаваш платени доставчици (Claude, платен Gemini)?\n\nТе харчат от AI бюджета в Autopilot.")) return;
        if (v("#gw-priv") === "strict-offline" && this.s.settings.privacy !== "strict-offline" && !confirm("Строго офлайн: отговаря само локален модел (Ollama), а търсенето в интернет, сайтовете и проучванията са изключени за AI. Продължаваш ли?")) return;
        this.s = await api("/ai/gateway", { method: "PUT", body: { privacy: v("#gw-priv"), mode: v("#gw-mode"), allowPaid: $("#gw-paid", el).checked, geminiTier: v("#gw-tier"), geminiModels: models, quota: { rpm: +v("#gw-rpm"), tpm: +v("#gw-tpm"), rpd: +v("#gw-rpd") }, concurrency: +v("#gw-conc"), ollamaUrl: v("#gw-ourl"), ollamaModel: v("#gw-omodel"), ollamaVisionModel: v("#gw-ovision"), cacheMin: +v("#gw-cache") } });
        toast("AI Gateway е запазен.", "ok");
        this.render(el, this.s, true);
      }),
    );
    $("#gw-disc", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const r = await api("/ai/gateway/discover", { method: "POST" });
        toast(`Google: ${r.count} достъпни модела`, "ok");
        this.render(el, r.status, false);
      }),
    );
  },
  async refresh(el, force = false) {
    this.s = await api("/ai/gateway");
    this.render(el, this.s, force || !$("#gw-mode", el));
    const [shelf, rc, pe] = await Promise.all([api("/ai/shelf"), api("/ai/receipts?limit=30"), api("/ai/personality")]);
    this.renderShelf(el, shelf, rc, pe, force || !$("#pe-style", el));
  },
  renderShelf(el, sh, rc, pe, form) {
    $("#gw-pin", el).textContent = `режим: ${PRIV[sh.privacy].split(" —")[0]}${sh.pin ? ` · закачен: ${NAME[sh.pin.provider]} ${sh.pin.model || ""}` : " · избор: автоматичен"}`;
    const tag = (e) => (e.usable ? '<span class="tag ok">може да отговаря</span>' : `<span class="tag ${e.installed ? "warn" : ""}">${esc(e.why || "не")}</span>`);
    $("#gw-shelf", el).innerHTML = `<div class="tbl-wrap" style="max-height:340px"><table class="tbl"><tr><th>Доставчик</th><th>Модел</th><th>Вид</th><th>Цена</th><th>Сега</th></tr>
      ${sh.shelf.map((e) => `<tr><td>${esc(NAME[e.provider] || e.provider)}${e.pinned ? ' <span class="tag">закачен</span>' : ""}</td><td><b>${esc(e.model)}</b></td><td>${e.kind === "local" ? "локален" : e.kind === "network" ? "в мрежата" : "облак"}</td><td>${e.cost === "free" ? "безплатен" : "платен"}</td><td>${tag(e)}</td></tr>`).join("")}</table></div>`;
    const t = rc.totals24h || [];
    $("#gw-rtot", el).textContent = t.length ? "24 ч.: " + t.map((x) => `${NAME[x.provider] || x.provider} ${x.n}${x.failed ? ` (${x.failed} неусп.)` : ""}${x.usd ? ` · $${x.usd.toFixed(3)}` : ""}`).join(" · ") : "";
    $("#gw-rcpt", el).innerHTML = rc.list.length ? `<div class="tbl-wrap" style="max-height:320px"><table class="tbl"><tr><th>Кога</th><th>Какво</th><th>Доставчик · точен модел</th><th>Заявки</th><th>Токени</th><th>Цена</th><th>Режим</th><th>Опитани преди това</th></tr>
      ${rc.list.map((r) => `<tr><td>${fmt.dt(r.at)}</td><td>${esc(r.kind)}${r.label ? ` · ${esc(r.label)}` : ""}</td><td>${r.ok ? "" : '<span class="tag warn">грешка</span> '}${esc(NAME[r.provider] || r.provider)} · <b>${esc(r.models.join(", ") || "—")}</b>${r.error ? `<div class="note">${esc(r.error)}</div>` : ""}</td><td class="num">${r.calls}</td><td class="num">${(r.tokens_in + r.tokens_out).toLocaleString("bg-BG")}</td><td class="num">${r.usd ? "$" + r.usd.toFixed(4) : "—"}</td><td>${esc(r.privacy)}${r.pii ? " · лични данни" : ""}</td><td class="note">${r.tried.map((x) => esc(`${x.provider}: ${x.why}`)).join("<br>")}</td></tr>`).join("")}</table></div>` : '<p class="note">Още няма AI заявки.</p>';
    if (!form) return;
    const P = pe.settings;
    $("#gw-pers", el).innerHTML = `<div class="form-grid">
      <div class="field full"><label>Стил</label><select id="pe-style">${Object.entries(pe.styles).map(([k, v]) => `<option value="${k}" ${k === P.style ? "selected" : ""}>${esc(v)}</option>`).join("")}</select></div>
      <div class="field full"><label>Хумор</label><select id="pe-humor"><option value="0" ${P.humor === 0 ? "selected" : ""}>без</option><option value="1" ${P.humor === 1 ? "selected" : ""}>сух, рядко</option><option value="2" ${P.humor === 2 ? "selected" : ""}>повече</option></select></div>
      <label class="switch full"><input type="checkbox" id="pe-addr" ${P.address ? "checked" : ""} /><i></i>Може да ти казва „шефе“</label>
      <label class="switch full"><input type="checkbox" id="pe-voice" ${P.voiceFriendly ? "checked" : ""} /><i></i>Кратки изречения за гласа</label>
    </div><p class="note">Личността сменя само <b>как</b> говори Nexora. Правилата (истина, източници, одобрения, лимити) не се променят.</p>`;
  },
  render(el, s, form) {
    const S = s.settings;
    $("#gw-kpis", el).innerHTML = `
      <div class="kpi"><span>Сега отговаря</span><b class="${s.available ? "pos" : "neg"}">${s.order[0] ? esc(NAME[s.order[0]]) : "никой"}</b><small>${s.available ? `ред: ${s.order.map((p) => NAME[p].split(" ")[0]).join(" → ")}` : esc(s.why || "")}</small></div>
      <div class="kpi"><span>Платени доставчици</span><b class="${S.allowPaid ? "warnc" : "pos"}">${S.allowPaid ? "РАЗРЕШЕНИ" : "ЗАБРАНЕНИ"}</b><small>${S.allowPaid ? "харчат от AI бюджета" : "само безплатни"}</small></div>
      ${Object.entries(s.providers).map(([p, x]) => `<div class="kpi"><span>${NAME[p]}</span><b class="${x.configured ? (x.down ? "warnc" : "pos") : ""}">${x.configured ? (x.down ? "ПАУЗА" : "ГОТОВ") : "—"}</b><small>${x.configured ? (x.down ? esc(x.down.why) : `${x.paid ? "платен" : "безплатен"} · ${x.requests} заявки`) : "не е настроен"}</small></div>`).join("")}
      <div class="kpi"><span>От кеша</span><b>${s.cacheHits}</b><small>еднакви заявки без нов разход</small></div>`;
    $("#gw-reset", el).textContent = s.quotaResetAt ? `първият модел се освобождава в ${new Date(s.quotaResetAt).toLocaleTimeString("bg-BG", { hour: "2-digit", minute: "2-digit" })}` : s.gemini.discoveredAt ? `модели от Google: ${fmt.dt(s.gemini.discoveredAt)} (${s.gemini.discovered})` : "";
    $("#gw-models", el).innerHTML = s.providers.gemini.configured ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Модел (по ред)</th><th>Състояние</th><th>Заявки днес</th><th>Токени днес</th><th>Откази (429)</th></tr>
      ${s.gemini.models.map((m) => `<tr><td><b>${esc(m.model)}</b></td><td>${m.ready ? '<span class="tag ok">готов</span>' : m.cooldown ? `<span class="tag warn">${esc(m.cooldown.why)}</span><div class="note">до ${new Date(m.cooldown.until).toLocaleString("bg-BG")}</div>` : '<span class="tag warn">лимитът на NEXORA</span>'}</td><td class="num">${m.today.rpd} / ${S.geminiTier === "free" ? S.quota.rpd : "∞"}</td><td class="num">${m.today.tokens.toLocaleString("bg-BG")}</td><td class="num">${m.today.errors429}</td></tr>`).join("")}</table></div>
      <p class="note">Дневната квота на Google се нулира в полунощ тихоокеанско време (10:00 българско). Ако Google откаже, моделът почива точно колкото каже Google.</p>` : `<p class="note">Няма GEMINI_API_KEY в .env.</p>`;
    if (!form) return;
    $("#gw-cfg", el).innerHTML = `<div class="form-grid">
      <div class="field full"><label>Поверителност</label><select id="gw-priv">${Object.entries(PRIV).map(([k, v]) => `<option value="${k}" ${k === S.privacy ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <div class="field full"><label>Ред на доставчиците</label><select id="gw-mode">${Object.entries(MODE).map(([k, v]) => `<option value="${k}" ${k === S.mode ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <label class="switch full"><input type="checkbox" id="gw-paid" ${S.allowPaid ? "checked" : ""} /><i></i>Разреши платени доставчици (Claude, платен Gemini)</label>
      <div class="field full"><label>Gemini план</label><select id="gw-tier"><option value="free" ${S.geminiTier === "free" ? "selected" : ""}>безплатен (квоти, без разход)</option><option value="paid" ${S.geminiTier === "paid" ? "selected" : ""}>платен (харчи от AI бюджета)</option></select></div>
      <div class="field"><label>Заявки / мин.</label><input id="gw-rpm" type="number" min="1" value="${S.quota.rpm}" /></div>
      <div class="field"><label>Заявки / ден</label><input id="gw-rpd" type="number" min="1" value="${S.quota.rpd}" /></div>
      <div class="field"><label>Токени / мин.</label><input id="gw-tpm" type="number" min="1000" step="1000" value="${S.quota.tpm}" /></div>
      <div class="field"><label>Едновременно</label><input id="gw-conc" type="number" min="1" max="10" value="${S.concurrency}" /></div>
      <div class="field full"><label>Gemini модели (празно = автоматично от Google)</label><input id="gw-list" value="${esc(S.geminiModels.join(", "))}" placeholder="автоматично" /></div>
      <div class="field"><label>Ollama адрес</label><input id="gw-ourl" value="${esc(S.ollamaUrl)}" /></div>
      <div class="field"><label>Ollama модел</label><input id="gw-omodel" value="${esc(S.ollamaModel)}" placeholder="напр. qwen3 (празно = изкл.)" /></div>
      <div class="field"><label>Ollama модел за изображения</label><input id="gw-ovision" value="${esc(S.ollamaVisionModel || "")}" placeholder="напр. qwen2.5vl:7b (Screen Vision офлайн)" /></div>
      <div class="field"><label>Кеш (мин.)</label><input id="gw-cache" type="number" min="0" max="1440" value="${S.cacheMin}" /></div>
    </div><p class="note">Квотите са за един Gemini модел на безплатния план. Провери своите в aistudio.google.com › Rate limits. Чатовете с инструменти не се кешират.</p>`;
  },
};
