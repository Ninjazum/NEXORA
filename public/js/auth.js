// Entry point: login (or first-time setup) before loading the command center.
// Steps the server may ask for: setup token (fresh install on a public server) → password → 2FA code,
// or 2FA enrolment (mandatory for remote access) with the key shown here.
const overlay = (html) => {
  let el = document.getElementById("auth");
  if (!el) {
    el = document.createElement("div");
    el.id = "auth";
    document.body.appendChild(el);
  }
  el.innerHTML = html;
  document.getElementById("boot")?.classList.add("done");
  return el;
};
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const MARK = `<svg viewBox="0 0 100 100" class="mark" aria-hidden="true"><path d="M21 84V29.45A3.5 3.5 0 0 1 26.97 26.97L42.58 42.58M57.42 57.42L73.03 73.03A3.5 3.5 0 0 0 79 70.55V16"/><circle cx="50" cy="50" r="10.5"/></svg>`;
const HEAD = `<div class="auth-head">${MARK}<h1>NEXORA</h1><button type="button" class="btn ghost small" data-ui-lang>EN / BG</button></div>`;

async function start() {
  let s;
  try {
    s = await fetch("/api/auth/status").then((r) => r.json());
  } catch {
    overlay(`<div class="auth-card">${HEAD}<p class="note">Сървърът не отговаря. Стартирай <code>start.bat</code>.</p></div>`);
    return;
  }
  if (s.authed) return import("./app.js");
  const setup = !s.setup;
  const st = { password: "", enroll: null, need2fa: false };

  const render = (err = "") => {
    const step = st.enroll ? "enroll" : st.need2fa ? "code" : "password";
    const el = overlay(`
      <form class="auth-card" id="auth-form" autocomplete="on">
        ${HEAD}
        <div class="auth-sub">${setup ? "ПЪРВО СТАРТИРАНЕ" : "КОМАНДЕН ЦЕНТЪР"}${s.remote ? " · ОТДАЛЕЧЕН ДОСТЪП" : ""}</div>
        ${step === "password" ? `
          ${setup && s.needSetupToken ? `<input id="auth-token" placeholder="setup токен (от лога на сървъра)" autocomplete="off" spellcheck="false" />` : ""}
          <input type="password" id="auth-pw" placeholder="${setup ? "нова парола (поне 10 символа)" : "парола"}" autocomplete="${setup ? "new-password" : "current-password"}" />
          ${setup ? `<input type="password" id="auth-pw2" placeholder="повтори паролата" autocomplete="new-password" />` : ""}
          <button class="btn primary">${setup ? "ЗАДАЙ И ВЛЕЗ" : "ВХОД"}</button>` : ""}
        ${step === "code" ? `
          <div class="auth-step">Двуфакторно удостоверяване</div>
          <input id="auth-code" inputmode="numeric" pattern="\\d{6}" maxlength="6" placeholder="6-цифрен код" autocomplete="one-time-code" class="auth-code" />
          <button class="btn primary">ПОТВЪРДИ</button>
          <button type="button" class="btn ghost small" id="auth-back">← назад</button>` : ""}
        ${step === "enroll" ? `
          <div class="auth-step">Включи 2FA (задължително за отдалечен достъп)</div>
          <ol class="auth-steps">
            <li>Отвори Google Authenticator, Microsoft Authenticator, Authy или 1Password.</li>
            <li>Добави акаунт → „Въведи ключ“ и постави ключа отдолу (тип: по време). На телефон може и директно: <a href="${esc(st.enroll.uri)}">отвори в приложението</a>.</li>
            <li>Въведи 6-цифрения код, който се появи.</li>
          </ol>
          <div class="auth-secret" id="auth-secret" title="копирай">${esc(st.enroll.secret.match(/.{1,4}/g).join(" "))}</div>
          <input id="auth-code" inputmode="numeric" pattern="\\d{6}" maxlength="6" placeholder="6-цифрен код" autocomplete="one-time-code" class="auth-code" />
          <button class="btn primary">ВКЛЮЧИ 2FA И ВЛЕЗ</button>
          <p class="note">Запиши ключа на сигурно място — без него и без телефона няма вход отдалечено.</p>` : ""}
        <p class="auth-err" id="auth-err">${esc(err)}</p>
        ${step === "password" ? `<p class="note">${setup ? (s.remote ? "Сървърът е публичен: setup токенът е в лога (docker compose logs nexora). Следва включване на 2FA." : "Паролата пази таблото от други програми и сайтове на този компютър. Запиши я — възстановяване няма.") : "Сесията важи 7 дни на този браузър."}</p>` : ""}
      </form>`);
    el.querySelector("input")?.focus();
    el.querySelector("#auth-back")?.addEventListener("click", () => {
      st.need2fa = false;
      st.password = "";
      render();
    });
    el.querySelector("#auth-secret")?.addEventListener("click", () => navigator.clipboard?.writeText(st.enroll.secret).catch(() => {}));
    el.querySelector("#auth-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const err = el.querySelector("#auth-err");
      if (step === "password") {
        st.password = el.querySelector("#auth-pw").value;
        if (setup && st.password !== el.querySelector("#auth-pw2").value) return (err.textContent = "Паролите не съвпадат.");
        st.token = el.querySelector("#auth-token")?.value.trim() || "";
      }
      const code = el.querySelector("#auth-code")?.value.trim() || "";
      const body = { password: st.password, setupToken: st.token, code, enrollId: st.enroll?.enrollId };
      const btn = el.querySelector("button.primary");
      btn.disabled = true;
      const r = await fetch(setup ? "/api/auth/setup" : "/api/auth/login", { method: "POST", headers: { "content-type": "application/json", "x-nexora-lang": document.documentElement.lang }, body: JSON.stringify(body) }).catch(() => null);
      const data = r ? await r.json().catch(() => ({})) : { error: "Няма връзка със сървъра." };
      btn.disabled = false;
      if (r?.ok) {
        el.remove();
        document.getElementById("boot")?.classList.remove("done");
        return import("./app.js");
      }
      if (data.enroll) {
        st.enroll = data.enroll;
        return render(step === "enroll" ? data.error : "");
      }
      if (data.enrollExpired) {
        st.enroll = null;
        return render(data.error);
      }
      if (data.need2fa) {
        st.need2fa = true;
        return render(step === "code" ? data.error : "");
      }
      if (step !== "password") {
        // wrong password after all → start over
        st.need2fa = false;
        st.enroll = null;
      }
      render(data.error || "Грешка.");
    });
  };
  render();
}
start();
