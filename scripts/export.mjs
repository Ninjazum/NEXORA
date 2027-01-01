// npm run export  →  NEXORA-share-YYYY-MM-DD.zip with ONLY code and docs, safe to send for a review.
// Never included: .env*, data/, backups/, volumes/, *.key, node_modules/, logs. Every file is scanned for tokens
// before it is written; if something looks like a real secret the export stops and says where.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const INCLUDE_DIRS = ["examples", "packages", ".github", "server", "public", "scripts", "mt5", "tests", "docs", "deploy", "plugins"];
const INCLUDE_FILES = ["tsconfig.json", "ROADMAP.md", "CHANGELOG.md", "LICENSE", "CONTRIBUTING.md", "SECURITY.md", ".gitattributes", "README.bg.md", "package.json", "package-lock.json", "README.md", "Dockerfile", "docker-compose.yml", ".dockerignore", ".gitignore", ".env.example", ".env.production.example", "start.bat", "stop.bat", "start.sh", "stop.sh", "start.command"];
const NEVER = [/(^|[\\/])\.env(?!\.(production\.)?example$)/, /(^|[\\/])node_modules([\\/]|$)/, /(^|[\\/])(data|backups|volumes)([\\/]|$)/, /\.key$/i, /\.log$/i, /(^|[\\/])\.git([\\/]|$)/, /\.zip$/i, /master\.key/i];
// Patterns of real credentials (test fixtures use obviously fake values that are allowed below)
const SECRET = [
  [/sk-ant-[A-Za-z0-9_-]{20,}/, "Anthropic API ключ"],
  [/shp(at|ca|ss)_[a-f0-9]{32}/, "Shopify токен"],
  [/xox[baprs]-[A-Za-z0-9-]{10,}/, "Slack токен"],
  [/\b\d{8,10}:AA[A-Za-z0-9_-]{30,}/, "Telegram бот токен"],
  [/[MN][A-Za-z\d]{23,25}\.[\w-]{6}\.[\w-]{27,}/, "Discord бот токен"],
  [/EAA[A-Za-z0-9]{60,}/, "Meta access token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "частен ключ"],
];
const ALLOW = [/tests[\\/]/]; // fixtures

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    const rel = path.relative(ROOT, full);
    if (NEVER.some((re) => re.test(rel))) continue;
    if (e.isDirectory()) walk(full, out);
    else out.push(rel);
  }
  return out;
}

const files = [...INCLUDE_DIRS.filter((d) => fs.existsSync(path.join(ROOT, d))).flatMap((d) => walk(path.join(ROOT, d))), ...INCLUDE_FILES.filter((f) => fs.existsSync(path.join(ROOT, f)))].sort();

const problems = [];
for (const rel of files) {
  if (ALLOW.some((re) => re.test(rel))) continue;
  const text = fs.readFileSync(path.join(ROOT, rel), "utf8");
  for (const [re, label] of SECRET) if (re.test(text)) problems.push(`${rel}: прилича на ${label}`);
}
if (problems.length) {
  console.error(`\n  Експортът е спрян — открити възможни тайни:\n  ${problems.join("\n  ")}\n  Премахни ги (сложи ги в .env) и опитай пак.\n`);
  process.exit(1);
}

// minimal ZIP writer (deflate) — no dependency
const entries = [];
const chunks = [];
let offset = 0;
const dosTime = (d) => ((d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1)) & 0xffff;
const dosDate = (d) => (((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate()) & 0xffff;
for (const rel of files) {
  const data = fs.readFileSync(path.join(ROOT, rel));
  const comp = zlib.deflateRawSync(data, { level: 9 });
  const name = Buffer.from(`NEXORA/${rel.split(path.sep).join("/")}`, "utf8");
  const crc = zlib.crc32(data);
  const mt = fs.statSync(path.join(ROOT, rel)).mtime;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0x0800, 6); local.writeUInt16LE(8, 8);
  local.writeUInt16LE(dosTime(mt), 10); local.writeUInt16LE(dosDate(mt), 12); local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(comp.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
  chunks.push(local, name, comp);
  entries.push({ name, crc, size: data.length, csize: comp.length, offset, mt });
  offset += local.length + name.length + comp.length;
}
const central = [];
for (const e of entries) {
  const h = Buffer.alloc(46);
  h.writeUInt32LE(0x02014b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(20, 6); h.writeUInt16LE(0x0800, 8); h.writeUInt16LE(8, 10);
  h.writeUInt16LE(dosTime(e.mt), 12); h.writeUInt16LE(dosDate(e.mt), 14); h.writeUInt32LE(e.crc, 16); h.writeUInt32LE(e.csize, 20); h.writeUInt32LE(e.size, 24);
  h.writeUInt16LE(e.name.length, 28); h.writeUInt32LE(e.offset, 42);
  central.push(h, e.name);
}
const cd = Buffer.concat(central);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
const out = path.join(ROOT, `NEXORA-share-${new Date().toLocaleDateString("sv-SE")}.zip`);
fs.writeFileSync(out, Buffer.concat([...chunks, cd, end]));
console.log(`\n  ${path.basename(out)} · ${entries.length} файла · ${(fs.statSync(out).size / 1048576).toFixed(2)} MB\n  Без .env, data/, backups, ключове и node_modules. Може да го изпратиш за преглед.\n`);
