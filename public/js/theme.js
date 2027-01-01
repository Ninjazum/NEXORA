// Runs before first paint (classic script in <head>): light, dark or the system setting.
(() => {
  const KEY = "nx.theme", sys = matchMedia("(prefers-color-scheme: dark)");
  const read = () => { try { return localStorage.getItem(KEY); } catch { return null; } };
  const apply = () => {
    const saved = read();
    document.documentElement.dataset.theme = saved === "light" || saved === "dark" ? saved : sys.matches ? "dark" : "light";
    dispatchEvent(new CustomEvent("nx:theme"));
  };
  apply();
  sys.addEventListener?.("change", apply);
  addEventListener("click", (e) => {
    if (!e.target.closest?.("[data-theme-toggle]")) return;
    try { localStorage.setItem(KEY, document.documentElement.dataset.theme === "dark" ? "light" : "dark"); } catch { /* private window */ }
    apply();
  });
})();
