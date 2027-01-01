// Example NEXORA plugin. It runs in its OWN sandboxed process: it can read only this folder, cannot write files or
// start programs, and has no secrets. NEXORA calls register(api) once after you enable it (Контрол › Модули).
// api (ALL calls are async): registerCapability, addTask (needs "tasks"), notify ("notify"), aiText ("ai"),
// requestAction ("action:<id>"), storage.get/set ("storage"), log, z (zod). Anything not in plugin.json is refused.
export function register(api) {
  api.registerCapability({
    id: "note", // becomes "hello-note.note"
    version: "1.1.0",
    label: "Бележка като задача",
    doc: "text: the note (3-160 chars). Creates a task for the founder.",
    params: api.z.object({ text: api.z.string().min(3).max(160) }),
    output: "задача",
    permissions: ["tasks"],
    risk: "low",
    async run(mission, step) {
      const t = await api.addTask({ title: `📝 ${step.params.text}`, dept: "assistant" });
      return { done: `задача „${t.title}“`, result: { taskId: t.id } };
    },
  });
  api.log("готов");
}
