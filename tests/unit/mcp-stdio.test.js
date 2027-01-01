import {test} from "node:test";
import assert from "node:assert/strict";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";
import {parseCsv} from "../../scripts/market-data.mjs";

test("MCP client can discover and call all five local tools",async t=>{
  const client=new Client({name:"test",version:"1"});
  await client.connect(new StdioClientTransport({command:process.execPath,args:["scripts/mcp.mjs"]}));
  t.after(()=>client.close());
  const {tools}=await client.listTools();
  assert.equal(tools.length,5);
  assert.ok(tools.every(tool=>tool.annotations.readOnlyHint && !tool.annotations.openWorldHint));
  const call=async(name,args={})=>(await client.callTool({name,arguments:args})).content[0].text;
  assert.equal(JSON.parse(await call("backtest")).stats.trades,79);
  assert.match(await call("strategy_report"),/Donchian Breakout/);
  const csv="time,open,high,low,close\n2026-01-01,2,3,1,2";
  assert.equal(JSON.parse(await call("analyze_csv",{csv})).rows,1);
  assert.throws(()=>parseCsv(csv+"\n2025-01-01,2,3,1,2"));
  assert.equal((await client.callTool({name:"analyze_csv",arguments:{csv:"file:///secret"}})).isError,true);
  assert.equal(JSON.parse(await call("position_size",{symbol:"EURUSD",entry:1.10,stopLoss:1.09,riskAmount:100})).lots,0.1);
  assert.equal(JSON.parse(await call("validate_workflow",{definition:{trigger:{type:"manual"},steps:[]}})).ok,false);
  const history=Array.from({length:300},(_,i)=>[1704067200+i*3600,2,3,1,2].join(","));
  assert.equal(JSON.parse(await call("backtest",{csv:["time,open,high,low,close",...history].join("\n")})).bars,300);
});
