// Finds MetaTrader 5 terminals on this PC and installs + compiles the NEXORA bridge EA into one of them.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { ROOT_DIR } from "../config.js";

export const EA_SOURCE = path.join(ROOT_DIR, "mt5", "NexoraBridge.mq5");
const TERMINALS_DIR = path.join(process.env.APPDATA || "", "MetaQuotes", "Terminal");

/** macOS and Linux: MetaQuotes' own installers run MT5 in Wine and keep its data here (metatrader5.com › Help). */
export function wineTerminals(platform = process.platform, home = os.homedir()) {
  const prefix = platform === "darwin" ? path.join(home, "Library", "Application Support", "net.metaquotes.wine.metatrader5") : path.join(home, ".mt5");
  const dataDir = path.join(prefix, "drive_c", "Program Files", "MetaTrader 5");
  if (!fs.existsSync(path.join(dataDir, "MQL5"))) return [];
  const ex5 = path.join(dataDir, "MQL5", "Experts", "NEXORA", "NexoraBridge.ex5");
  const installed = fs.existsSync(ex5);
  // MetaEditor is a Windows program inside Wine: NEXORA copies the file, the person compiles it there (F7)
  return [{ id: "wine", name: "MetaTrader 5 (Wine)", installDir: dataDir, dataDir, canCompile: false, installed, installedAt: installed ? fs.statSync(ex5).mtimeMs : null }];
}

/** Every MT5 data folder that has an MQL5 directory, with its install path and display name. */
export function listTerminals() {
  if (process.platform !== "win32") return wineTerminals();
  if (!fs.existsSync(TERMINALS_DIR)) return [];
  const out = [];
  for (const id of fs.readdirSync(TERMINALS_DIR)) {
    const dataDir = path.join(TERMINALS_DIR, id);
    const mql5 = path.join(dataDir, "MQL5");
    if (!fs.existsSync(mql5)) continue;
    let installDir = null;
    try {
      // origin.txt is UTF-16LE with a BOM
      installDir = fs.readFileSync(path.join(dataDir, "origin.txt")).toString("utf16le").replace(/^﻿/, "").trim();
    } catch {}
    const editor = installDir ? path.join(installDir, "metaeditor64.exe") : null;
    const target = path.join(mql5, "Experts", "NEXORA");
    out.push({
      id,
      name: installDir ? path.basename(installDir) : id.slice(0, 8),
      installDir,
      dataDir,
      canCompile: Boolean(editor && fs.existsSync(editor)),
      installed: fs.existsSync(path.join(target, "NexoraBridge.ex5")),
      installedAt: fs.existsSync(path.join(target, "NexoraBridge.ex5")) ? fs.statSync(path.join(target, "NexoraBridge.ex5")).mtimeMs : null,
    });
  }
  return out;
}

/** Copies the EA to MQL5/Experts/NEXORA and compiles it with that terminal's MetaEditor. */
export async function installEa(terminalId) {
  const t = listTerminals().find((x) => x.id === terminalId);
  if (!t) throw new Error("Терминалът не е намерен.");
  const mql5 = path.join(t.dataDir, "MQL5");
  const dir = path.join(mql5, "Experts", "NEXORA");
  fs.mkdirSync(dir, { recursive: true });
  const src = path.join(dir, "NexoraBridge.mq5");
  fs.copyFileSync(EA_SOURCE, src);
  if (!t.canCompile) return { ok: true, compiled: false, path: src, log: "MetaEditor не е намерен — отвори файла в MetaEditor и натисни Compile (F7)." };

  const logFile = path.join(dir, "NexoraBridge.build.log");
  await new Promise((resolve) => {
    execFile(path.join(t.installDir, "metaeditor64.exe"), [`/compile:${src}`, `/include:${mql5}`, `/log:${logFile}`], { timeout: 120000, windowsHide: true }, () => resolve());
  });
  let log = "";
  try {
    log = fs.readFileSync(logFile).toString("utf16le").replace(/^﻿/, "");
  } catch {}
  const result = log.match(/Result:\s*(\d+)\s*errors?,\s*(\d+)\s*warnings?/i);
  const errors = result ? Number(result[1]) : null;
  const compiled = fs.existsSync(path.join(dir, "NexoraBridge.ex5")) && errors === 0;
  return {
    ok: compiled,
    compiled,
    path: src,
    summary: result ? result[0] : "няма резултат от компилатора",
    log: log.split(/\r?\n/).filter((l) => /error|warning|Result/i.test(l)).slice(-15).join("\n"),
  };
}
