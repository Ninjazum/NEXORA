// REST routes for the controlled MCP integration (owner only).
import { bus } from "./bus.js";
import { listServers, addServer, removeServer, discoverTools, setServerEnabled, setTool, callMcpTool, toolName, mcpStatus } from "./mcp/client.js";

export function mountMcpApi(api, broadcast) {
  let t;
  bus.on("mcp.changed", () => {
    clearTimeout(t);
    t = setTimeout(() => broadcast({ type: "commerce.changed", what: "mcp" }), 300);
  });
  api.get("/mcp", (_req, res) => res.json({ servers: listServers(), status: mcpStatus() }));
  api.post("/mcp/servers", (req, res) => res.json(addServer({ name: req.body?.name, url: req.body?.url, authHeader: req.body?.authHeader || undefined }, "ти")));
  api.delete("/mcp/servers/:id", (req, res) => {
    removeServer(req.params.id, "ти");
    res.json({ ok: true });
  });
  api.post("/mcp/servers/:id/discover", async (req, res) => res.json(await discoverTools(req.params.id)));
  api.post("/mcp/servers/:id/enabled", (req, res) => res.json(setServerEnabled(req.params.id, Boolean(req.body?.enabled), "ти")));
  api.post("/mcp/servers/:id/tools/:tool", (req, res) => res.json(setTool(req.params.id, req.params.tool, { enabled: req.body?.enabled, mode: req.body?.mode }, "ти")));
  // your own test call — the same rules as for the AI (approval mode → a decision first)
  api.post("/mcp/servers/:id/tools/:tool/call", async (req, res) => res.json(await callMcpTool(toolName(req.params.id, req.params.tool), req.body?.args || {}, "ти (тест)")));
}
