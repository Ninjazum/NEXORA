import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { TEMPLATES, backtestCandles } from "../packages/backtest/index.js";
import { positionSize, SYMBOLS } from "../packages/risk-engine/index.js";
import { validateDefinition } from "../packages/automations/index.js";
import { sampleCandles, parseCsv } from "./market-data.mjs";

const server = new McpServer({ name: "nexora", version: "1.2.0" });
function register(name, description, inputSchema, run) {
  server.registerTool(name, {
    description, inputSchema,
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
  }, async args => {
    try {
      const result = run(args);
      return { content: [{type:"text", text:typeof result === "string" ? result : JSON.stringify(result)}] };
    } catch (error) {
      return {isError:true, content:[{type:"text",text:error.message}]};
    }
  });
}
const csv = z.string().max(1500000).describe("Inline CSV with time,open,high,low,close and optional volume. No paths or URLs.");
const input = {
  csv: csv.optional(),
  strategy: z.enum(["ema","rsi","donchian"]).default("donchian"),
  riskPct: z.number().min(0.05).max(10).default(0.5)
};
function run({csv, strategy, riskPct}) {
  const bars = csv === undefined ? sampleCandles() : parseCsv(csv);
  if (bars.length < 200) throw Error("Provide at least 200 candles for backtesting.");
  const template = TEMPLATES[["ema","rsi","donchian"].indexOf(strategy)];
  const {stats} = backtestCandles(bars,{...template,riskPct});
  return {source:csv===undefined?"synthetic, seed 173":"inline CSV",bars:bars.length,strategy:template.name,riskPct,stats};
}
register("analyze_csv","Summarize supplied OHLCV rows without reading files.",{csv},({csv})=>{
  const bars=parseCsv(csv);
  return {rows:bars.length,first:bars[0].t,last:bars.at(-1).t,low:Math.min(...bars.map(b=>b.l)),high:Math.max(...bars.map(b=>b.h)),lastClose:bars.at(-1).c};
});
register("backtest","Simulate an existing rule on inline candles or a seeded sample.",input,run);
register("strategy_report","Return a Markdown summary for a simulated strategy. No files are written.",input,args=>{
  const {source,bars,strategy,riskPct,stats:s}=run(args);
  return ["# "+strategy+" simulation",source+" · "+bars+" candles · "+riskPct+"% risk per trade",
    "Trades | Net return | Maximum drawdown | Win rate","---|---|---|---",
    [s.trades,s.netPct+"%",s.maxDrawdownPct+"%",s.winRate+"%"].join(" | "),
    "Simulated results only. No live orders."].join("\n\n").replace(/\| Win rate\n\n/,"| Win rate\n").replace(/---\n\n/,"---\n");
});
const amount=z.number().positive().max(1e12);
register("position_size","Estimate a simulated position using built-in contract specifications.",{
  symbol:z.enum(Object.keys(SYMBOLS)),entry:amount,stopLoss:amount,riskAmount:amount,
  accountCurrency:z.string().regex(/^[A-Z]{3}$/).default("USD"),
  rates:z.record(z.string().regex(/^[A-Z]{6}$/),amount).optional()
},args=>{
  const r=positionSize(args);
  if (!r.distance || !r.vpp || !Number.isFinite(r.lots)) throw Error("Check prices and conversion rates.");
  return r;
});
register("validate_workflow","Check step references and approval paths. Does not execute a workflow.",{
  definition:z.object({trigger:z.record(z.string(),z.unknown()),steps:z.array(z.record(z.string(),z.unknown())).max(30)})
},({definition})=>{
  const {ok,errors}=validateDefinition(definition);
  return {ok,errors};
});
await server.connect(new StdioServerTransport());
