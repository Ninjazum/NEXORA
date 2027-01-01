// "Мозъкът" — free-form Markdown notes in data/brain/ (you edit them in Памет › Бележки). The structured memory
// (core/memory.js) is what agents search; every entry appended here is mirrored there with its source, and the notes
// that existed before the structured memory were imported once.
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR } from "./config.js";
import { bus, log } from "./bus.js";
import { importBrain, systemRemember } from "./core/memory.js";

const DIR = path.join(DATA_DIR, "brain");
const DEFAULT_DOCS = {
  "business.md": "# Бизнесът\n\nNEXORA — AI automation & SaaS. Модули: Trading, Commerce, AI Core.\n\n## Цели\n- \n\n## Продукти и услуги\n- \n",
  "decisions.md": "# Решения\n\nВажни решения с дата и причина. Агентите добавят тук, когато решиш нещо.\n",
  "rules.md": "# Правила\n\nТвърди правила за агентите (търговия, разходи, комуникация).\n\n- Без реална търговия без изрично одобрение.\n- Нищо не се изпраща на клиенти без преглед.\n",
  "people.md": "# Хора и контакти\n\nКлиенти, партньори, доставчици — без пароли и лични номера.\n",
  "ideas.md": "# Идеи\n\nПродуктови и бизнес идеи за проучване.\n",
};

function ensure() {
  fs.mkdirSync(DIR, { recursive: true });
  for (const [name, body] of Object.entries(DEFAULT_DOCS)) {
    const f = path.join(DIR, name);
    if (!fs.existsSync(f)) fs.writeFileSync(f, body);
  }
}
ensure();
try {
  const head = (t) => t.split(/^- \*\*/m)[0].trim();
  const n = importBrain(fs.readdirSync(DIR).filter((f) => f.endsWith(".md")).map((name) => {
    const text = fs.readFileSync(path.join(DIR, name), "utf8");
    // an untouched template ("Важни решения с дата…") is not knowledge — only the default rules are
    return { name, text, skipHead: name !== "rules.md" && DEFAULT_DOCS[name] && head(text) === head(DEFAULT_DOCS[name]) };
  }));
  if (n) log("info", "brain", `Старите бележки са пренесени в структурираната памет (${n} записа)`);
} catch (err) {
  log("warn", "brain", `Пренасянето на бележките в паметта не успя: ${err.message}`);
}
const KIND_OF = { "decisions.md": "decision", "ideas.md": "note", "people.md": "fact", "business.md": "fact", "trading-journal.md": "experience", "reports.md": "experience", "content.md": "experience" };

const safeName = (n) => {
  const base = String(n || "")
    .toLowerCase()
    .replace(/\.md$/, "")
    .replace(/[^a-z0-9а-я_-]/gi, "-") // also removes dots and slashes → no path traversal
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  if (!base) throw new Error("Невалидно име на бележка.");
  return `${base}.md`;
};

export function listDocs() {
  ensure();
  return fs.readdirSync(DIR).filter((f) => f.endsWith(".md")).map((f) => {
    const st = fs.statSync(path.join(DIR, f));
    const body = fs.readFileSync(path.join(DIR, f), "utf8");
    return { name: f, title: body.match(/^#\s+(.+)/m)?.[1] ?? f, size: st.size, updatedAt: st.mtimeMs, lines: body.split("\n").length };
  }).sort((a, b) => b.updatedAt - a.updatedAt);
}

export function readDoc(name) {
  const f = path.join(DIR, safeName(name));
  if (!fs.existsSync(f)) throw new Error(`Няма бележка ${name}.`);
  return fs.readFileSync(f, "utf8");
}

export function writeDoc(name, body) {
  const n = safeName(name);
  fs.writeFileSync(path.join(DIR, n), String(body).slice(0, 200_000));
  bus.emit("brain.changed", n);
  return n;
}

/** Append a dated entry — how agents "remember". */
export function remember(name, text, who = "NEXORA") {
  const n = safeName(name || "decisions");
  const f = path.join(DIR, n);
  if (!fs.existsSync(f)) fs.writeFileSync(f, `# ${n.replace(".md", "")}\n`);
  const stamp = new Date().toLocaleString("sv-SE").slice(0, 16);
  fs.appendFileSync(f, `\n- **${stamp}** · ${who}: ${String(text).replace(/\n+/g, " ").slice(0, 1500)}`);
  try {
    const t = String(text).replace(/s+/g, " ").trim();
    systemRemember({ kind: KIND_OF[n] || "note", title: t.slice(0, 80), content: t.slice(0, 4000), tags: [n.replace(".md", "")], source: who });
  } catch {}
  log("ai", "brain", `${who} записа в ${n}: ${String(text).slice(0, 80)}`);
  bus.emit("brain.changed", n);
  bus.emit("agents.msg", { dept: "brain", from: who, to: "Мозъкът", text: `записа в ${n}: ${String(text).slice(0, 120)}` });
  return n;
}

export function deleteDoc(name) {
  const n = safeName(name);
  if (DEFAULT_DOCS[n]) throw new Error("Основните бележки не могат да се трият — изчисти съдържанието.");
  fs.rmSync(path.join(DIR, n), { force: true });
  bus.emit("brain.changed", n);
}

/** Case-insensitive search over all notes. */
export function searchBrain(query, limit = 20) {
  const q = String(query || "").toLowerCase().trim();
  if (!q) return [];
  const words = q.split(/\s+/).filter(Boolean);
  const hits = [];
  for (const d of listDocs()) {
    const lines = readDoc(d.name).split("\n");
    lines.forEach((line, i) => {
      const l = line.toLowerCase();
      if (words.every((w) => l.includes(w))) hits.push({ doc: d.name, line: i + 1, text: line.trim().slice(0, 300) });
    });
  }
  return hits.slice(0, limit);
}
