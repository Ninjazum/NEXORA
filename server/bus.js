import { EventEmitter } from "node:events";

/** In-process event bus: every module publishes here and the WebSocket layer forwards to the HUD. */
export const bus = new EventEmitter();
bus.setMaxListeners(50);

const activity = [];

/** Append to the activity log and broadcast it. level: info | ok | warn | error | ai | discord */
export function log(level, source, message) {
  const entry = { ts: Date.now(), level, source, message: String(message) };
  activity.push(entry);
  if (activity.length > 200) activity.shift();
  bus.emit("log", entry);
  const tag = `[${source}]`.padEnd(10);
  console.log(`${new Date(entry.ts).toLocaleTimeString()} ${tag} ${entry.message}`);
  return entry;
}

export function recentActivity(limit = 60) {
  return activity.slice(-limit);
}
