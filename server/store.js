import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { DATA_DIR } from "./config.js";
import { bus } from "./bus.js";
import { keepUnreadable } from "./jsonfile.js";

const LEADS_FILE = path.join(DATA_DIR, "leads.json");

export const LEAD_STAGES = ["new", "contacted", "demo", "proposal", "won", "lost"];

function load() {
  try {
    return JSON.parse(fs.readFileSync(LEADS_FILE, "utf8"));
  } catch (err) {
    keepUnreadable(LEADS_FILE, err);
    return [];
  }
}

let leads = load();

function save() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = LEADS_FILE + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(leads, null, 2));
  fs.renameSync(tmp, LEADS_FILE);
  bus.emit("leads", leads);
}

export function listLeads() {
  return leads;
}

export function addLead({ company, contact = "", industry = "", service = "", value = 0, notes = "", source = "hud" }) {
  const lead = {
    id: crypto.randomUUID().slice(0, 8),
    company,
    contact,
    industry,
    service,
    value: Number(value) || 0,
    notes,
    source,
    stage: "new",
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };
  leads.push(lead);
  save();
  return lead;
}

export function updateLead(id, patch) {
  const lead = leads.find((l) => l.id === id);
  if (!lead) return null;
  for (const key of ["stage", "notes", "value", "contact", "service", "industry"]) {
    if (patch[key] !== undefined) lead[key] = key === "value" ? Number(patch[key]) || 0 : patch[key];
  }
  lead.updatedAt = Date.now();
  save();
  return lead;
}

export function deleteLead(id) {
  const before = leads.length;
  leads = leads.filter((l) => l.id !== id);
  if (leads.length !== before) save();
  return leads.length !== before;
}

export function pipelineSummary() {
  const byStage = Object.fromEntries(LEAD_STAGES.map((s) => [s, 0]));
  let openValue = 0;
  let wonValue = 0;
  for (const l of leads) {
    byStage[l.stage] = (byStage[l.stage] || 0) + 1;
    if (l.stage === "won") wonValue += l.value;
    else if (l.stage !== "lost") openValue += l.value;
  }
  return { total: leads.length, byStage, openValue, wonValue };
}
