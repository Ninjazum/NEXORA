// Theme tokens as canvas colours: tint("--ok"), tint("var(--s1)", 0.2) or tint("#22aa88", 0.2).
let cache = new Map();
addEventListener("nx:theme", () => (cache = new Map()));
addEventListener("hashchange", () => cache.clear()); // --lc changes with the area

export function tint(color, alpha = 1) {
  const key = `${color}|${alpha}`;
  if (cache.has(key)) return cache.get(key);
  let hex = color;
  const name = color.match(/--[\w-]+/)?.[0];
  // --lc is set on <body>, the other tokens on <html>
  for (let n = name; n; n = hex.match(/--[\w-]+/)?.[0]) hex = getComputedStyle(document.body).getPropertyValue(n).trim() || "#888888";
  const n = parseInt(hex.slice(1), 16);
  const out = `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${alpha})`;
  cache.set(key, out);
  return out;
}
