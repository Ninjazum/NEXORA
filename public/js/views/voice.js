// Nexora › Глас: connect ElevenLabs, pick a voice (British, calm voices are suggested first), tune it, test it.
import { $, $$, esc, fmt, api, withBusy, toast, emit } from "../ui.js";

const SAMPLE = "Добро утро, шефе. Всички системи работят нормално. Имате две одобрения в изчакване и една нова поръчка.";
const player = () => window.__nexoraVoice;

export const voicePage = {
  mount(el) {
    el.innerHTML = `
      <div class="page-head"><div><h1>Гласът на Nexora</h1><p>Nexora говори с глас от ElevenLabs — спокоен британски „асистентски“ тон с лек AI ефект. Ключът се пази криптиран и никога не стига до браузъра. Без него ползвам гласа на браузъра.</p></div></div>
      <div id="vs-body" style="margin-bottom:14px"><p class="note">Зареждам Voice Studio…</p></div>
      <div id="vc-body"><p class="note">Зареждам…</p></div>`;
    el.addEventListener("click", async (e) => {
      const b = e.target.closest("[data-act]");
      if (!b) return;
      const act = b.dataset.act;
      if (act === "connect") {
        const r = await withBusy(b, () => api("/voice/connect", { method: "POST", body: { apiKey: $("#vc-key", el).value } }));
        toast(`ElevenLabs е свързан (${r.tier || "план"}).`, "ok");
        emit("voice:changed");
        return this.refresh(el);
      }
      if (act === "disconnect") {
        if (!confirm("Изключване на ElevenLabs? Ключът се изтрива от този компютър.")) return;
        await api("/voice/connect", { method: "DELETE" });
        emit("voice:changed");
        return this.refresh(el);
      }
      if (act === "preview") {
        b.classList.add("busy");
        const ok = await player()?.speak(SAMPLE, { voiceId: b.dataset.id }).catch((err) => toast(err.message, "error"));
        b.classList.remove("busy");
        if (ok === false) toast("Гласът не е достъпен — провери ключа.", "error");
        return;
      }
      if (act === "pick") {
        await withBusy(b, () => api("/voice/settings", { method: "PUT", body: { voiceId: b.dataset.id, voiceName: b.dataset.name } }));
        toast(`Гласът на Nexora: ${b.dataset.name}`, "ok");
        emit("voice:changed");
        return this.refresh(el);
      }
      if (act === "save") {
        const v = (id) => Number($(id, el).value);
        await withBusy(b, () => api("/voice/settings", { method: "PUT", body: { modelId: $("#vc-model", el).value, stability: v("#vc-stab"), similarity: v("#vc-sim"), style: v("#vc-style"), speed: v("#vc-speed"), maxCharsPerReply: v("#vc-max"), monthlyCharCap: v("#vc-cap"), enabled: $("#vc-on", el).checked } }));
        player()?.setEffect(v("#vc-fx"));
        toast("Настройките на гласа са запазени.", "ok");
        emit("voice:changed");
        return this.refresh(el);
      }
      if (act === "test") {
        await api("/voice/settings", { method: "PUT", body: { stability: Number($("#vc-stab", el).value), similarity: Number($("#vc-sim", el).value), style: Number($("#vc-style", el).value), speed: Number($("#vc-speed", el).value), modelId: $("#vc-model", el).value } });
        player()?.setEffect(Number($("#vc-fx", el).value));
        await player()?.refreshStatus();
        const ok = await player()?.speak($("#vc-text", el).value || SAMPLE);
        if (ok === false) toast("Първо избери глас.", "error");
      }
      if (act === "stop") player()?.cancel();
      if (act === "studio-save") {
        const v = (id) => $(id, el);
        const body = { tts: v("#vs-tts").value, stt: v("#vs-stt").value, wakeWord: v("#vs-wake").checked, wakePhrase: v("#vs-phrase").value.trim() || "nexora", bargeIn: v("#vs-barge").checked, mute: v("#vs-mute").checked, chunkChars: Number(v("#vs-chunk").value), lang: v("#vs-lang").value, vad: { minSpeechMs: Number(v("#vs-min").value), endSilenceMs: Number(v("#vs-end").value), bargeInMs: Number(v("#vs-bi").value), sensitivity: Number(v("#vs-sens").value) } };
        if (body.wakeWord && !this.ls?.stt?.ready) return toast("Wake word иска локален Whisper — инсталирай го (виж „Какво да инсталирам“).", "error");
        await withBusy(b, () => api("/voice/studio", { method: "PUT", body }));
        toast(body.wakeWord ? "Запазено. Микрофонът слуша за „NEXORA“ (разпознаването е на този компютър)." : "Voice Studio е запазен.", "ok");
        return this.refreshStudio(el);
      }
    });
    el.addEventListener("input", (e) => {
      const r = e.target.closest("input[type=range]");
      if (r) $(`[data-out="${r.id}"]`, el).textContent = r.value;
      if (r?.id === "vc-fx") player()?.setEffect(Number(r.value));
    });
  },
  async refreshStudio(el) {
    const ls = (this.ls = await api("/voice/local"));
    const S = ls.settings, hw = ls.hardware, rc = ls.recommend;
    const gpu = hw.gpus.find((g) => g.cuda) || hw.gpus[0];
    const localVoices = "speechSynthesis" in window ? speechSynthesis.getVoices().filter((x) => x.localService) : [];
    const tag = (ok, yes, no) => `<span class="tag ${ok ? "ok" : "warn"}">${ok ? yes : no}</span>`;
    const hasRec = (ls.ollama.installed || []).some((m) => m === rc.llm.model || m.startsWith(rc.llm.model.split(":")[0]));
    $("#vs-body", el).innerHTML = `<section class="panel"><header class="panel-head"><span class="idx">LOC</span><h2>VOICE STUDIO — ЛОКАЛЕН AI И ГЛАС</h2><span class="note">режим: ${esc(ls.privacy)}</span></header>
      <div class="kpis">
        <div class="kpi"><span>Компютър</span><b style="font-size:15px">${hw.ramGb} GB RAM</b><small>${esc(gpu ? `${gpu.name}${gpu.vramGb ? ` · ${gpu.vramGb} GB` : ""}` : "без видеокарта")} · ${hw.cores} нишки</small></div>
        <div class="kpi"><span>Локален модел (Ollama)</span><b style="font-size:15px">${ls.ollama.error ? "не отговаря" : ls.ollama.installed?.length ? esc(ls.ollama.installed.slice(0, 2).join(", ")) : "няма модел"}</b><small>препоръка: ${esc(rc.llm.model)}${hasRec ? " ✓" : ""}</small></div>
        <div class="kpi"><span>Разпознаване на реч</span><b style="font-size:15px">${ls.stt.ready ? esc(`${ls.stt.engine} · ${ls.stt.model}`) : "само в облака (браузъра)"}</b><small>${ls.stt.ready ? "локално — звукът не напуска компютъра" : esc(ls.stt.why)}</small></div>
        <div class="kpi"><span>Локален глас</span><b style="font-size:15px">${ls.piper.ready ? `Piper · ${esc(ls.piper.voice)}` : localVoices.length ? `${localVoices.length} гласа на системата` : "няма"}</b><small>${ls.piper.ready ? "локално" : localVoices.length ? esc(localVoices.slice(0, 2).map((x) => `${x.name} (${x.lang})`).join(", ")) : esc(ls.piper.why)}</small></div>
      </div>
      <div class="grid g2">
        <div class="form-grid">
          <div class="field"><label>Глас (говори)</label><select id="vs-tts">${[["auto", "Авто: ElevenLabs → Piper → браузъра"], ["elevenlabs", "ElevenLabs (облак)"], ["piper", "Piper (локален)"], ["browser", "Гласът на браузъра / системата"]].map(([k, v]) => `<option value="${k}" ${S.tts === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
          <div class="field"><label>Разпознаване (слуша)</label><select id="vs-stt">${[["auto", "Авто: локален Whisper, ако е инсталиран"], ["local", "Само локален Whisper"], ["browser", "Браузъра (Chrome/Edge — облак)"]].map(([k, v]) => `<option value="${k}" ${S.stt === k ? "selected" : ""}>${v}</option>`).join("")}</select></div>
          <label class="switch full"><input type="checkbox" id="vs-wake" ${S.wakeWord ? "checked" : ""} /><i></i>Wake word — казваш „<input id="vs-phrase" aria-label="Wake word" value="${esc(S.wakePhrase)}" style="width:90px" />“ и командата ${ls.stt.ready ? "" : '<span class="warnc">(иска локален Whisper)</span>'}</label>
          <label class="switch full"><input type="checkbox" id="vs-barge" ${S.bargeIn ? "checked" : ""} /><i></i>Прекъсване — заговориш ли, докато Nexora говори, той спира</label>
          <label class="switch full"><input type="checkbox" id="vs-mute" ${S.mute ? "checked" : ""} /><i></i>Тихо — Nexora не говори (и команда „тихо“ / „говори пак“)</label>
          <div class="field"><label>Език</label><select id="vs-lang">${["bg", "en", "de", "auto"].map((x) => `<option ${S.lang === x ? "selected" : ""}>${x}</option>`).join("")}</select></div>
          <div class="field"><label>Части за гласа (знака)</label><input id="vs-chunk" type="number" min="60" max="400" value="${S.chunkChars}" /></div>
          <div class="field"><label>Реч поне (ms)</label><input id="vs-min" type="number" min="100" max="2000" step="50" value="${S.vad.minSpeechMs}" /></div>
          <div class="field"><label>Край след тишина (ms)</label><input id="vs-end" type="number" min="300" max="3000" step="50" value="${S.vad.endSilenceMs}" /></div>
          <div class="field"><label>Прекъсване след (ms)</label><input id="vs-bi" type="number" min="200" max="3000" step="50" value="${S.vad.bargeInMs}" /></div>
          <div class="field"><label>Чувствителност (×шума)</label><input id="vs-sens" type="number" min="1.2" max="8" step="0.1" value="${S.vad.sensitivity}" /></div>
          <div class="field full"><button class="btn primary small" data-act="studio-save">ЗАПАЗИ VOICE STUDIO</button></div>
        </div>
        <div><b>Какво да инсталирам за този компютър</b>
          <ul class="note" style="line-height:1.7">
            <li><b>Локален AI:</b> ${esc(rc.llm.why)} → <code>${esc(rc.llm.install)}</code> и после го избери в AI Gateway (Ollama модел). ${hasRec ? "✓ вече е инсталиран" : ""}</li>
            <li><b>Разпознаване на реч:</b> Whisper ${esc(rc.whisper.model)} — ${esc(rc.whisper.why)}.<br>${esc(rc.whisper.cpp)}<br>или ${esc(rc.whisper.python)}</li>
            <li><b>Глас:</b> ${esc(rc.tts.install)}</li>
          </ul>
          <p class="note">NEXORA не тегли и не инсталира модели сама. С локален Whisper звукът ти не напуска компютъра. Разпознаването на Chrome/Edge праща звука в облака и в „строго офлайн“ е изключено.</p></div>
      </div></section>`;
  },
  async refresh(el) {
    this.refreshStudio(el).catch((err) => ($("#vs-body", el).innerHTML = `<p class="note neg">${esc(err.message)}</p>`));
    const s = await api("/voice");
    const body = $("#vc-body", el);
    if (!s.connected) {
      body.innerHTML = `
        <div class="grid g2">
          <section class="panel"><header class="panel-head"><span class="idx">KEY</span><h2>СВЪРЖИ ELEVENLABS</h2></header>
            <div class="row-flex"><input id="vc-key" type="password" placeholder="ElevenLabs API ключ" autocomplete="off" data-private /><button class="btn primary" data-act="connect" style="flex:none">СВЪРЖИ</button></div>
            <ol class="help-steps" style="margin-top:12px">
              <li>Регистрирай се на elevenlabs.io (безплатният план стига за тест; за много говорене — Starter/Creator).</li>
              <li>Профил → <b>API Keys</b> → Create. Права: Text to Speech, Voices (read), Models (read), User (read).</li>
              <li>Постави ключа тук — NEXORA проверява кой модел говори български и го избира.</li>
            </ol></section>
          <section class="panel"><header class="panel-head"><span class="idx">?</span><h2>ЗА ГЛАСА</h2></header>
            <p class="note">Оригиналният глас на J.A.R.V.I.S. от филмите принадлежи на актьор и не може законно да се копира. Тук избираш британски, спокоен глас от библиотеката на ElevenLabs — същият „асистентски“ стил — и NEXORA добавя лек ефект (присъствие, малко пространство, фин „синтетичен“ слой).</p>
            <p class="note">Текущо Nexora говори с гласа на браузъра (безплатно, но роботизирано).</p></section>
        </div>`;
      return;
    }
    const st = s.settings, plan = s.plan;
    const pct = plan?.limit ? Math.round((plan.used / plan.limit) * 100) : 0;
    const models = s.models || [];
    body.innerHTML = `
      ${s.error ? `<div class="disclaimer">⚠ ${esc(s.error)}</div>` : ""}
      <div class="kpis">
        <div class="kpi"><span>Глас на Nexora</span><b>${esc(st.voiceName || "— избери —")}</b><small>${st.enabled ? "включен" : "изключен"}</small></div>
        <div class="kpi"><span>ElevenLabs план</span><b>${esc(plan?.tier || "—")}</b><small>${plan ? `${fmt.num(plan.used, 0)} / ${fmt.num(plan.limit, 0)} знака (${pct}%)` : ""}</small></div>
        <div class="kpi"><span>NEXORA този месец</span><b>${fmt.num(s.usage.chars, 0)}</b><small>лимит ${fmt.num(st.monthlyCharCap, 0)} · от кеша ${fmt.num(s.usage.cached, 0)} безплатно</small></div>
        <div class="kpi"><span>Модел</span><b style="font-size:15px">${esc(models.find((m) => m.id === st.modelId)?.name || st.modelId || "—")}</b><small>${models.find((m) => m.id === st.modelId)?.bulgarian ? "говори български ✓" : '<span class="warnc">без потвърден български</span>'}</small></div>
      </div>
      <div class="grid g3">
        <section class="panel span2"><header class="panel-head"><span class="idx">VOX</span><h2>ГЛАСОВЕ</h2><span class="note">★ = британски, спокоен — най-близо до стила на Nexora</span></header>
          <div class="vc-grid">${(s.voices || []).map((v) => `<div class="vc-card ${v.id === st.voiceId ? "sel" : ""}">
              <div class="head"><b>${v.jarvis ? "★ " : ""}${esc(v.name)}</b>${v.id === st.voiceId ? '<span class="tag ok">ИЗБРАН</span>' : ""}</div>
              <div class="sub">${esc([v.gender, v.age, v.accent].filter(Boolean).join(" · "))}</div>
              <div class="sub">${esc([v.description, v.useCase].filter(Boolean).join(" · "))}</div>
              <div class="row-flex" style="gap:6px;margin-top:8px"><button class="chip" data-act="preview" data-id="${esc(v.id)}">▶ ЧУЙ</button>${v.id === st.voiceId ? "" : `<button class="chip" data-act="pick" data-id="${esc(v.id)}" data-name="${esc(v.name)}">ИЗБЕРИ</button>`}</div>
            </div>`).join("") || '<p class="note">Няма гласове в акаунта.</p>'}</div>
          <p class="note">„Чуй“ казва кратко изречение на български (~110 знака, после е от кеша безплатно).</p></section>
        <div class="stack">
          <section class="panel"><header class="panel-head"><span class="idx">CFG</span><h2>НАСТРОЙКИ</h2></header>
            <div class="form-grid">
              <label class="switch full"><input type="checkbox" id="vc-on" ${st.enabled ? "checked" : ""} /><i></i>Nexora говори с този глас</label>
              <div class="field full"><label>Модел</label><select id="vc-model">${models.map((m) => `<option value="${esc(m.id)}" ${m.id === st.modelId ? "selected" : ""}>${esc(m.name)}${m.bulgarian ? " · БГ ✓" : ""}</option>`).join("")}</select></div>
              ${[["vc-stab", "Стабилност", st.stability, 0, 1, 0.05], ["vc-sim", "Сходство с гласа", st.similarity, 0, 1, 0.05], ["vc-style", "Изразителност", st.style, 0, 1, 0.05], ["vc-speed", "Скорост", st.speed, 0.7, 1.2, 0.05], ["vc-fx", "AI ефект (в браузъра)", player()?.effectLevel() ?? 0.5, 0, 1, 0.05]]
                .map(([id, l, val, min, max, step]) => `<div class="field full"><label>${l} <b data-out="${id}">${val}</b></label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}" /></div>`).join("")}
              <div class="field"><label>Макс. знака на отговор</label><input id="vc-max" type="number" min="50" max="5000" step="50" value="${st.maxCharsPerReply}" /></div>
              <div class="field"><label>Месечен лимит (знака)</label><input id="vc-cap" type="number" min="0" step="1000" value="${st.monthlyCharCap}" /></div>
            </div>
            <div class="row-flex" style="margin-top:10px;gap:6px"><button class="btn primary small" data-act="save" style="flex:none">ЗАПАЗИ</button><button class="btn ghost small" data-act="disconnect" style="flex:none">ИЗКЛЮЧИ ELEVENLABS</button></div>
            <p class="note">Дългите отговори се казват до лимита — останалото е в конзолата. 0 = без лимит в NEXORA (важи само планът ти).</p></section>
          <section class="panel"><header class="panel-head"><span class="idx">TST</span><h2>ТЕСТ</h2></header>
            <textarea id="vc-text" rows="3" style="width:100%">${esc(SAMPLE)}</textarea>
            <div class="row-flex" style="margin-top:8px;gap:6px"><button class="btn small" data-act="test" style="flex:none">▶ КАЖИ</button><button class="btn ghost small" data-act="stop" style="flex:none">■ СПРИ</button></div></section>
        </div>
      </div>`;
  },
};
