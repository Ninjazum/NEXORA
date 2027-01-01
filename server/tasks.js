// Задачи — the shared task board for you and the agents.
import crypto from "node:crypto";
import { z } from "zod";
import { jsonFile } from "./jsonfile.js";
import { bus, log } from "./bus.js";

const db = jsonFile("tasks.json", { items: [] });
export const TASK_STATUS = ["todo", "doing", "done"];

const TaskInput = z.object({
  title: z.string().min(1).max(200),
  notes: z.string().max(4000).optional().default(""),
  dept: z.string().max(40).optional().default("assistant"),
  due: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  priority: z.enum(["low", "normal", "high"]).optional().default("normal"),
  createdBy: z.string().max(60).optional().default("ти"),
});

const today = () => new Date().toLocaleDateString("sv-SE");

export const listTasks = () => db.get().items;

export function addTask(raw) {
  const t = { id: crypto.randomUUID().slice(0, 8), ...TaskInput.parse(raw), status: "todo", result: null, createdAt: Date.now(), updatedAt: Date.now() };
  t.due ||= today();
  db.get().items.push(t);
  db.save();
  log("info", "tasks", `Нова задача: ${t.title} (${t.createdBy})`);
  bus.emit("tasks.changed");
  return t;
}

export function updateTask(id, patch) {
  const t = db.get().items.find((x) => x.id === id);
  if (!t) throw new Error("Няма такава задача.");
  if (patch.status && TASK_STATUS.includes(patch.status)) {
    t.status = patch.status;
    if (patch.status === "done") t.doneAt = Date.now();
  }
  for (const k of ["title", "notes", "dept", "due", "priority", "result"]) if (patch[k] !== undefined) t[k] = patch[k];
  t.updatedAt = Date.now();
  db.save();
  bus.emit("tasks.changed");
  return t;
}

export function deleteTask(id) {
  db.get().items = db.get().items.filter((x) => x.id !== id);
  db.save();
  bus.emit("tasks.changed");
}

/** "ЗАДАЧИ ДНЕС x / y": tasks due today or overdue and still open, plus the ones finished today. */
export function todayStats() {
  const d = today();
  const items = db.get().items;
  const relevant = items.filter((t) => (t.due && t.due <= d && t.status !== "done") || (t.status === "done" && new Date(t.doneAt).toLocaleDateString("sv-SE") === d));
  return { done: relevant.filter((t) => t.status === "done").length, total: relevant.length };
}
