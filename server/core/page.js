// The HUD page, adjusted to the privacy mode: in "strict-offline" the Google web fonts are removed (the CSS falls back to
// system fonts) and <meta name="nexora-offline"> tells the page scripts not to load anything from the internet.
// If you put the fonts into public/fonts/fonts.css yourself, that local file is used instead of Google in every mode.
import fs from "node:fs";
import path from "node:path";
import { PUBLIC_DIR } from "../config.js";
import { privacyMode } from "../ai-gateway.js";

let cache = { mtime: 0, html: "" };
export function indexHtml() {
  const f = path.join(PUBLIC_DIR, "index.html");
  const m = fs.statSync(f).mtimeMs;
  if (m !== cache.mtime) cache = { mtime: m, html: fs.readFileSync(f, "utf8") };
  const offline = privacyMode() === "strict-offline";
  const localFonts = fs.existsSync(path.join(PUBLIC_DIR, "fonts", "fonts.css"));
  let html = cache.html;
  if (offline || localFonts) {
    html = html.replace(/\s*<link rel="preconnect" href="https:\/\/fonts\.(googleapis|gstatic)\.com"[^>]*\/>/g, "").replace(/<link href="https:\/\/fonts\.googleapis\.com\/css2[^"]*" rel="stylesheet" \/>/, localFonts ? '<link href="/fonts/fonts.css" rel="stylesheet" />' : "");
  }
  if (offline) html = html.replace("<head>", '<head>\n  <meta name="nexora-offline" content="1" />');
  return html;
}
