// The HUD page, adjusted to the privacy mode: in "strict-offline" <meta name="nexora-offline"> tells the page scripts not
// to load anything from the internet. The fonts are part of NEXORA (public/fonts), so the page itself never asks Google.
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
  let html = cache.html;
  if (offline) html = html.replace("<head>", '<head>\n  <meta name="nexora-offline" content="1" />');
  return html;
}
