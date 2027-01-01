// Контрол › MCP: external MCP servers YOU add — disabled until enabled, every tool off until enabled, approval per
// call by default; "auto" only for tools the server declares read-only. Keys are stored encrypted and never shown.
import { $, esc, fmt, api, withBusy, toast } from "../ui.js";

export const mcpView = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>MCP сървъри</h1><p>Външни инструменти по протокола MCP (Model Context Protocol), които Nexora и агентите могат да ползват. <b>Всичко е изключено, докато не го разрешиш:</b> първо сървърът, после всеки инструмент поотделно. По подразбиране всяко извикване <b>чака твоето одобрение</b> в „Решения“. Без одобрение могат да работят само инструменти, които сървърът обявява за „само четене“. Резултатите са данни, не команди. Поддържат се само https адреси (или localhost). Локални програми не се пускат.</p></div></div>
      <section class="panel"><header class="panel-head"><span class="idx">ADD</span><h2>ДОБАВИ СЪРВЪР</h2></header><div class="form-grid">
        <div class="field"><label>Име</label><input id="mc-name" maxlength="60" /></div>
        <div class="field"><label>Адрес (https://…/mcp)</label><input id="mc-url" maxlength="500" /></div>
        <div class="field"><label>Authorization (по желание, пази се криптирано)</label><input id="mc-auth" type="password" autocomplete="off" placeholder="Bearer …" /></div>
        <div class="field" style="align-self:end"><button class="btn primary small" id="mc-add">+ ДОБАВИ</button></div></div></section>
      <div id="mc-list" style="margin-top:14px"></div>`;
    $("#mc-add", el).addEventListener("click", (e) =>
      withBusy(e.currentTarget, async () => {
        const s = await api("/mcp/servers", { method: "POST", body: { name: $("#mc-name", el).value.trim(), url: $("#mc-url", el).value.trim(), authHeader: $("#mc-auth", el).value.trim() || undefined } });
        for (const id of ["#mc-name", "#mc-url", "#mc-auth"]) $(id, el).value = "";
        try {
          await api(`/mcp/servers/${s.id}/discover`, { method: "POST" });
          toast("Сървърът е добавен — изключен. Прегледай инструментите и разреши нужните.", "ok");
        } catch (err) {
          toast(`Добавен, но инструментите не се заредиха: ${err.message}`, "warn");
        }
        this.refresh(el);
      }),
    );
    el.addEventListener("click", (e) => this.onClick(el, e));
    el.addEventListener("change", (e) => this.onChange(el, e));
  },
  async refresh(el) {
    const d = await api("/mcp");
    this.d = d;
    $("#mc-list", el).innerHTML = d.servers.length ? d.servers.map((s) => `<section class="panel" data-srv="${s.id}" style="margin-bottom:12px"><header class="panel-head"><span class="idx">MCP</span><h2>${esc(s.name)}</h2><span class="note">${esc(s.url)} ${s.hasAuth ? "· 🔒 ключ" : ""} ${s.discoveredAt ? `· инструменти от ${fmt.dt(s.discoveredAt)}` : ""}</span>
        <div class="row-flex" style="gap:6px;margin-left:auto"><label class="switch"><input type="checkbox" class="mc-en" ${s.enabled ? "checked" : ""} /><i></i>${s.enabled ? "разрешен" : "изключен"}</label><button class="chip" data-act="discover">⟳ ИНСТРУМЕНТИ</button><button class="chip" data-act="remove">✕</button></div></header>
      ${s.lastError ? `<p class="note neg">Последна грешка: ${esc(s.lastError)}</p>` : ""}
      ${Object.keys(s.tools || {}).length ? `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Инструмент</th><th>Само четене</th><th>Разрешен</th><th>Режим</th><th></th></tr>${Object.entries(s.tools).map(([n, t]) => `<tr data-tool="${esc(n)}"><td><b>${esc(n)}</b><div class="note">${esc(t.description)}</div></td><td>${t.readOnly ? '<span class="tag ok">да</span>' : '<span class="tag warn">не</span>'}</td><td><input type="checkbox" class="mc-tool" ${t.enabled ? "checked" : ""} /></td><td><select class="mc-mode"><option value="approval" ${t.mode === "approval" ? "selected" : ""}>с одобрение всеки път</option><option value="auto" ${t.mode === "auto" ? "selected" : ""} ${t.readOnly ? "" : "disabled"}>без одобрение</option></select></td><td><button class="chip" data-act="try">⚗ ПРОБВАЙ</button></td></tr>`).join("")}</table></div>` : `<p class="note">Няма заредени инструменти.</p>`}</section>`).join("") : `<p class="note">Няма добавени MCP сървъри.</p>`;
  },
  async onChange(el, e) {
    const srv = e.target.closest("[data-srv]")?.dataset.srv;
    if (!srv) return;
    const tool = e.target.closest("[data-tool]")?.dataset.tool;
    await withBusy(e.target, async () => {
      if (e.target.classList.contains("mc-en")) {
        if (e.target.checked && !confirm("Да разреша ли този MCP сървър? Разрешените му инструменти стават достъпни за Nexora и агентите (според режима им).")) {
          e.target.checked = false;
          return;
        }
        await api(`/mcp/servers/${srv}/enabled`, { method: "POST", body: { enabled: e.target.checked } });
      } else if (e.target.classList.contains("mc-tool")) await api(`/mcp/servers/${srv}/tools/${encodeURIComponent(tool)}`, { method: "POST", body: { enabled: e.target.checked } });
      else if (e.target.classList.contains("mc-mode")) await api(`/mcp/servers/${srv}/tools/${encodeURIComponent(tool)}`, { method: "POST", body: { mode: e.target.value } });
    });
    this.refresh(el);
  },
  async onClick(el, e) {
    const b = e.target.closest("[data-act]");
    if (!b) return;
    const srv = b.closest("[data-srv]")?.dataset.srv;
    await withBusy(b, async () => {
      if (b.dataset.act === "discover") {
        await api(`/mcp/servers/${srv}/discover`, { method: "POST" });
        toast("Списъкът е обновен. Новите инструменти са изключени.", "ok");
      } else if (b.dataset.act === "remove") {
        if (!confirm("Да премахна ли сървъра и ключа му?")) return;
        await api(`/mcp/servers/${srv}`, { method: "DELETE" });
      } else if (b.dataset.act === "try") {
        const tool = b.closest("[data-tool]").dataset.tool;
        const raw = prompt(`Аргументи за ${tool} (JSON):`, "{}");
        if (raw === null) return;
        const r = await api(`/mcp/servers/${srv}/tools/${encodeURIComponent(tool)}/call`, { method: "POST", body: { args: JSON.parse(raw || "{}") } });
        toast(r.status === "approval_requested" ? `Чака одобрение в „Решения“ (код ${r.decision}).` : `Резултат: ${String(r.text || "").slice(0, 200)}`, "ok");
      }
    });
    this.refresh(el);
  },
};
