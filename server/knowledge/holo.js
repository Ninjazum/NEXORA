// HOLO — the bare-hand gesture deck (holo-gestures-free, MIT, © Zubair Trabzada / AI Workshop Studio LLC), served by
// NEXORA instead of its Python server, fully offline:
//   • the page is the original holo.html with three changes made when it is served: its paths point at /holo/…, the
//     two CDN fallbacks (jsdelivr / googleapis) are removed — so nothing can be loaded from the internet — and its
//     POSTs carry NEXORA's CSRF header. The inline script is served as /holo/app.mjs so the CSP needs no
//     'unsafe-inline' for scripts (only the import map, pinned by its sha256).
//   • hand tracking = the vendored MediaPipe (Apache-2.0) WASM + model; 3D = vendored three.js (MIT); props = the two
//     Smithsonian CC0 scans. The camera frames never leave the page.
//   • the cards are NEXORA's own knowledge: memories, notes, research, missions, businesses (folders = orbs)
//   • owner login required for the page and the data; the camera is allowed only on /holo/
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { ROOT_DIR, DATA_DIR } from "../config.js";
import { db } from "../core/db.js";
import { validSession, cookieToken } from "../core/auth.js";
import { listDocs, readDoc } from "../brain.js";

export const HOLO_DIR = () => process.env.NEXORA_HOLO_DIR || path.join(ROOT_DIR, "references", "nexora-upgrade", "holo-gestures-free", "holo-gestures-free");
const MIME = { ".mjs": "text/javascript; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".wasm": "application/wasm", ".task": "application/octet-stream", ".glb": "model/gltf-binary" };

let built = null;
/** The served page + module, derived from the original holo.html (cached by its mtime). */
export function holoBuild() {
  const f = path.join(HOLO_DIR(), "holo.html");
  if (!fs.existsSync(f)) return null;
  const mtime = fs.statSync(f).mtimeMs;
  if (built?.mtime === mtime) return built;
  let html = fs.readFileSync(f, "utf8");
  const m = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  if (!m) throw new Error("holo.html: no module script");
  let js = m[1];
  const rewrites = [
    // the two CDN fallbacks → a clear offline error (nothing is fetched from the internet)
    [/import\('https:\/\/cdn\.jsdelivr\.net\/npm\/three@[^']+'\)/g, "Promise.reject(new Error('NEXORA: offline build, no CDN'))"],
    [/import\('https:\/\/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[^']+'\)/g, "Promise.reject(new Error('NEXORA: offline build, no CDN'))"],
    [/'https:\/\/cdn\.jsdelivr\.net\/npm\/@mediapipe\/tasks-vision@[^']+\/wasm'/g, "'/holo/vendor/wasm'"],
    [/'https:\/\/storage\.googleapis\.com\/mediapipe-models\/[^']+'/g, "'/holo/vendor/hand_landmarker.task'"],
    // paths
    [/'\/vendor\//g, "'/holo/vendor/"],
    [/'\/vendor\/wasm'/g, "'/holo/vendor/wasm'"],
    [/'\/props\/'/g, "'/holo/props/'"],
    [/fetch\('\/api\/(tree|props|notes)'\)/g, "fetch('/api/holo/$1')"],
    // POSTs: NEXORA's CSRF header
    [/fetch\('\/api\/(diag|state)', \{ method:'POST', headers:\{'Content-Type':'application\/json'\}/g, "fetch('/api/holo/$1', { method:'POST', headers:{'Content-Type':'application/json','x-nexora':'1'}"],
    [/fetch\('\/api\/state', \{ method:'POST',\s*headers:\{'Content-Type':'application\/json'\}/g, "fetch('/api/holo/state', { method:'POST', headers:{'Content-Type':'application/json','x-nexora':'1'}"],
  ];
  for (const [re, to] of rewrites) js = js.replace(re, to);
  const importmap = '{ "imports": { "three": "/holo/vendor/three.module.js" } }';
  html = html
    .replace(/<script type="importmap">[\s\S]*?<\/script>/, `<script type="importmap">${importmap}</script>`)
    .replace(m[0], '<script type="module" src="/holo/app.mjs"></script>')
    .replace("<head>", '<head>\n<!-- HOLO (MIT) © Zubair Trabzada / AI Workshop Studio LLC — served offline by NEXORA; see /holo/LICENSE -->');
  const leftovers = [...`${html}\n${js}`.matchAll(/https?:\/\/(?!localhost)[^\s'"`)]+/g)].map((x) => x[0]).filter((u) => !/^https?:\/\/(www\.)?(skool\.com|youtube\.com|3d\.si\.edu)/.test(u));
  const hash = crypto.createHash("sha256").update(importmap).digest("base64");
  built = { mtime, html, js, importmapHash: `'sha256-${hash}'`, external: leftovers };
  return built;
}

const ownerOnly = (req, res) => {
  if (validSession(cookieToken(req.headers.cookie))) return true;
  res.status(401).type("text/html").send('<!doctype html><meta charset="utf-8"><p style="font:16px system-ui;padding:40px">HOLO е само за теб — <a href="/">влез в NEXORA</a> и отвори пак.</p>');
  return false;
};
const pageHeaders = (res, b) => {
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=(), payment=()");
  res.setHeader("Content-Security-Policy", ["default-src 'self'", `script-src 'self' ${b.importmapHash} 'wasm-unsafe-eval'`, "worker-src 'self' blob:", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "media-src 'self' blob: mediastream:", "connect-src 'self' blob: data:", "object-src 'none'", "base-uri 'self'", "frame-ancestors 'none'"].join("; "));
  res.setHeader("Cache-Control", "no-store");
};

// ── the cards: NEXORA's knowledge as folders (orbs) of notes ──
const card = (name, title, text) => {
  const full = String(text || "").trim();
  return { name: String(name).slice(0, 60), title: String(title || name).replace(/\s+/g, " ").slice(0, 48), body: full.slice(0, 420), full: full.slice(0, 4000) };
};
export function holoTree(limit = 14) {
  const tree = [];
  const KIND = { fact: "ФАКТИ", decision: "РЕШЕНИЯ", procedure: "ПРОЦЕДУРИ", rule: "ПРАВИЛА", experience: "ОПИТ", preference: "ПРЕДПОЧИТАНИЯ" };
  for (const [k, label] of Object.entries(KIND)) {
    const rows = db.prepare("SELECT id, title, content, source FROM memories WHERE kind = ? AND status = 'active' ORDER BY pinned DESC, updated_at DESC LIMIT ?").all(k, limit);
    if (rows.length) tree.push({ kind: "folder", name: label, files: rows.map((r) => card(`memory-${r.id}`, r.title, `${r.content}\n\nИзточник: ${r.source}`)) });
  }
  const res = db.prepare("SELECT id, objective, report FROM research WHERE status = 'done' ORDER BY finished_at DESC LIMIT ?").all(limit);
  if (res.length) tree.push({ kind: "folder", name: "ПРОУЧВАНИЯ", files: res.map((r) => {
    let rep = null;
    try {
      rep = JSON.parse(r.report || "null");
    } catch {}
    return card(`research-${r.id}`, rep?.title || r.objective, `${(rep?.summary || "").replace(/\[\d+(?:, \d+)*\]/g, "")}${rep?.quality ? `\n\nКачество ${rep.quality.score}/100 · ${rep.sources?.length || 0} източника` : ""}`);
  }) });
  const ms = db.prepare("SELECT id, title, goal, status FROM missions WHERE status != 'cancelled' ORDER BY updated_at DESC LIMIT ?").all(limit);
  if (ms.length) tree.push({ kind: "folder", name: "МИСИИ", files: ms.map((m) => card(`mission-${m.id}`, m.title, `${m.goal}\n\nСъстояние: ${m.status}`)) });
  const bz = db.prepare("SELECT id, name, type, status FROM businesses WHERE status != 'archived' ORDER BY created_at LIMIT ?").all(limit);
  if (bz.length) tree.push({ kind: "folder", name: "БИЗНЕСИ", files: bz.map((b) => card(`business-${b.id}`, b.name, `${b.type} · ${b.status}`)) });
  try {
    const docs = listDocs().slice(0, limit);
    if (docs.length) tree.push({ kind: "folder", name: "БЕЛЕЖКИ", files: docs.map((d) => {
      let t = "";
      try {
        t = readDoc(d.name).replace(/^#.*$/m, "");
      } catch {}
      return card(d.name, d.title, t);
    }) });
  } catch {}
  if (!tree.length) tree.push({ kind: "folder", name: "NEXORA", files: [card("welcome", "Още няма знание", "Паметта, проучванията и мисиите на NEXORA ще се появят тук като кълба и карти.")] });
  return tree;
}

export function mountHolo(app, api) {
  app.get(["/holo", "/holo/"], (req, res) => {
    if (!ownerOnly(req, res)) return;
    const b = holoBuild();
    if (!b) return res.status(404).send("HOLO не е намерен (references/nexora-upgrade/holo-gestures-free).");
    pageHeaders(res, b);
    res.type("text/html").send(b.html);
  });
  app.get("/holo/app.mjs", (req, res) => {
    if (!ownerOnly(req, res)) return;
    const b = holoBuild();
    res.setHeader("Cache-Control", "no-store");
    res.type("text/javascript").send(b.js);
  });
  app.get("/holo/LICENSE", (_req, res) => res.type("text/plain").send(fs.readFileSync(path.join(HOLO_DIR(), "LICENSE"), "utf8")));
  // vendored libraries and props: only files inside vendor/ and props/, no traversal
  app.get(/^\/holo\/(vendor|props)\/(.+)$/, (req, res) => {
    if (!ownerOnly(req, res)) return;
    const base = path.join(HOLO_DIR(), req.params[0]);
    const p = path.normalize(path.join(base, req.params[1]));
    if (!p.startsWith(base + path.sep) || !fs.existsSync(p) || !fs.statSync(p).isFile()) return res.status(404).end();
    res.setHeader("Cache-Control", "private, max-age=86400");
    res.type(MIME[path.extname(p)] || "application/octet-stream").send(fs.readFileSync(p));
  });
  api.get("/holo/tree", (_req, res) => res.json(holoTree()));
  api.get("/holo/notes", (_req, res) => res.json(holoTree().flatMap((f) => f.files).slice(0, 18)));
  api.get("/holo/props", (_req, res) => {
    try {
      res.json(fs.readdirSync(path.join(HOLO_DIR(), "props")).filter((x) => x.endsWith(".glb")).sort().slice(0, 6));
    } catch {
      res.json([]);
    }
  });
  // what the hands did / the page's own crash report — kept locally (data/holo), never sent anywhere
  const save = (name) => (req, res) => {
    const dir = path.join(DATA_DIR, "holo");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), JSON.stringify({ ...(req.body && typeof req.body === "object" ? req.body : {}), ts: Date.now() }).slice(0, 20000));
    res.json({ ok: true });
  };
  api.post("/holo/state", save("holo-state.json"));
  api.post("/holo/diag", save("holo-diag.json"));
  api.get("/holo/diag", (_req, res) => {
    try {
      res.json(JSON.parse(fs.readFileSync(path.join(DATA_DIR, "holo", "holo-diag.json"), "utf8")));
    } catch {
      res.json(null);
    }
  });
}
