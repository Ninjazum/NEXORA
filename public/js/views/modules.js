// Control › Модули: built-in modules and plugins, what each can do (capabilities), risk and permissions.
import { esc, api, withBusy, toast, $ } from "../ui.js";

const RISK = { low: ["нисък", "ok"], medium: ["среден", "warn"], high: ["висок", "err"] };

export const modulesView = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Модули и плъгини</h1><p>Всеки модул регистрира своите <b>способности</b>: какво може да прави, с какви параметри, риск и права. Business Commander планира само със способностите на <b>включените</b> модули. Нов бизнес се добавя като модул или плъгин, без промени в Commander. <b>Плъгините са изключени</b>, докато не ги разрешиш. Всеки работи в <b>отделен изолиран процес</b>: чете само своята папка, не пише файлове, не пуска програми, не вижда тайни и ползва само декларираните права. Разрешаването одобрява <b>точно тези файлове</b> — ако се променят, плъгинът не се зарежда, докато не го одобриш отново.</p></div><div class="actions"><button class="btn small" id="md-reload">⟳ ЗАРЕДИ РАЗРЕШЕНИТЕ</button></div></div>
      <div id="md-list"></div>`;
    $("#md-reload", el).addEventListener("click", (e) => withBusy(e.currentTarget, async () => {
      const r = await api("/modules/reload", { method: "POST" });
      toast(r.loaded.length ? `Заредени: ${r.loaded.join(", ")}` : "Няма нови плъгини за зареждане.", "ok");
      this.refresh(el);
    }));
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-test]");
      if (!b) return;
      const raw = prompt(`Параметри за „${b.dataset.test}“ (JSON):`, "{}");
      if (raw === null) return;
      await withBusy(b, async () => {
        let params;
        try {
          params = JSON.parse(raw || "{}");
        } catch {
          throw new Error("Параметрите трябва да са JSON.");
        }
        const r = await api(`/modules/capabilities/${encodeURIComponent(b.dataset.test)}/test`, { method: "POST", body: { params } });
        toast(r?.done ? `Готово: ${String(r.done).slice(0, 140)}` : r?.wait ? `Чака: ${r.wait}` : "Изпълнено.", "ok");
      });
    });
    el.addEventListener("change", async (e) => {
      const t = e.target.closest("[data-mod]");
      if (!t) return;
      if (t.checked && t.dataset.plugin === "1" && !confirm(`Да разреша ли плъгина „${t.dataset.name}“?\n\nПлъгинът е код. Ще работи в изолиран процес с правата: ${t.dataset.perms || "няма"}.\nРазрешаването одобрява сегашните му файлове. Разрешавай само плъгини, на които вярваш.`)) {
        t.checked = false;
        return;
      }
      await withBusy(t.parentElement, async () => {
        const r = await api(`/modules/${t.dataset.mod}`, { method: "PUT", body: { enabled: t.checked } });
        if (r.loadNeeded) await api("/modules/reload", { method: "POST" }).catch(() => {});
        toast(r.loadNeeded ? "Разрешено и заредено в изолиран процес (ако няма грешка — виж по-долу)." : t.checked ? "Модулът е включен." : "Модулът е изключен — Commander вече не планира с него.", "ok");
      });
      this.refresh(el);
    });
  },
  async refresh(el) {
    const d = await api("/modules");
    const caps = (list) => `<div class="tbl-wrap" style="max-height:none"><table class="tbl"><tr><th>Способност</th><th>Версия</th><th>Риск</th><th>Одобрение</th><th>Права</th></tr>${list.map((c) => `<tr><td><b>${esc(c.label)}</b><div class="note">${esc(c.id)}</div></td><td>${esc(c.version)}</td><td><span class="tag ${RISK[c.risk][1]}">${RISK[c.risk][0]}</span></td><td>${c.approval === "always" ? "всеки път" : "с плана на мисията"}</td><td class="note">${esc((c.permissions || []).join(", ") || "—")}</td></tr>`).join("")}</table></div>`;
    const builtins = d.modules.filter((m) => m.builtin);
    const plugins = d.plugins;
    $("#md-list", el).innerHTML = `
      ${builtins.map((m) => `<section class="panel" style="margin-bottom:12px"><header class="panel-head"><span class="idx">MOD</span><h2>${esc(m.name).toUpperCase()}</h2><span class="note">${esc(m.description)}</span><label class="switch" style="margin-left:auto"><input type="checkbox" data-mod="${m.id}" ${m.enabled ? "checked" : ""} ${m.id === "core" ? "disabled" : ""} /><i></i>${m.enabled ? "включен" : "изключен"}</label></header>${caps(m.capabilities)}</section>`).join("")}
      <section class="panel"><header class="panel-head"><span class="idx">PLG</span><h2>ПЛЪГИНИ</h2><span class="note">папка plugins/ · виж plugins/README.md</span></header>
        ${plugins.length ? plugins.map((p) => {
          const loaded = d.modules.find((m) => m.id === p.id);
          return `<div class="md-plugin"><div class="ln-head"><b>${esc(p.name)}</b><span class="note">${esc(p.id)} v${esc(p.version || "?")}</span>${p.error ? `<span class="tag err">${esc(p.error)}</span>` : loaded && p.sandbox?.ready ? '<span class="tag ok">работи в изолиран процес</span>' : p.loadError ? `<span class="tag err">${esc(p.loadError)}</span>` : p.enabled ? '<span class="tag warn">разрешен — натисни „Зареди“</span>' : '<span class="tag">изключен</span>'}${p.sandbox?.restarts ? `<span class="tag warn">рестарти ${p.sandbox.restarts}</span>` : ""}
            ${p.error ? "" : `<label class="switch" style="margin-left:auto"><input type="checkbox" data-mod="${p.id}" data-plugin="1" data-name="${esc(p.name)}" data-perms="${esc((p.permissions || []).join(", "))}" ${p.enabled ? "checked" : ""} /><i></i>разреши</label>`}</div>
            <div class="note">${esc(p.description || "")}</div><div class="note">Права: ${esc((p.permissions || []).join(", ") || "няма")}</div>${loaded ? caps(loaded.capabilities) + `<div class="row-flex" style="gap:4px;margin-top:4px">${loaded.capabilities.map((c) => `<button class="chip" data-test="${esc(c.id)}">⚗ ПРОБВАЙ ${esc(c.label)}</button>`).join("")}</div>` : ""}</div>`;
        }).join("") : '<p class="note">Няма плъгини в папката plugins/.</p>'}
      </section>`;
  },
};
