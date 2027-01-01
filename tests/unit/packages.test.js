import {test} from 'node:test';
import assert from 'node:assert/strict';
import { backtestCandles, TEMPLATES } from "../../packages/backtest/index.js";
test("backtest public API",()=>{
  const bars = Array.from({length: 500}, (_, i) => {
    const c = 100 + Math.sin(i / 10) * 5;
    return {t: 1704067200000 + i * 3600000, o:c, h:c+1, l:c-1, c, v:1};
  });
  const result = backtestCandles(bars, TEMPLATES[1], {tf:"1h"});
  assert.equal(result.stats.trades,result.trades.length); assert.equal(result.curve.length, result.trades.length+1);
});
import { AgentConfig } from "../../packages/agents/index.js";
test("agents public API",()=>{
  const result = AgentConfig.parse({name:"Reader", objective:"Summarize the report"});
  assert.equal(result.autonomy,"observe"); assert.equal(result.model.allowPaid,false);
});
import { validateDefinition } from "../../packages/automations/index.js";
test("automations public API",()=>{
  const result = validateDefinition({
    trigger:{type:"manual"},
    steps:[{id:"check", type:"approval", config:{title:"Review report"}}]
  });
  assert.ok(result.ok); assert.equal(validateDefinition({trigger:{type:"manual"},steps:[{id:"post",type:"http",config:{method:"POST",url:"https://example.org"}}]}).ok,false);
});
import { positionSize } from "../../packages/risk-engine/index.js";
test("risk-engine public API",()=>{
  const result = positionSize({
    symbol:"EURUSD", entry:1.10, stopLoss:1.09,
    riskAmount:100, accountCurrency:"USD"
  });
  assert.equal(result.lots,0.1);
});
import { selectProviders } from "../../packages/ai-gateway/index.js";
test("ai-gateway public API",()=>{
  const result = selectProviders(
    {mode:"auto", privacy:"strict-offline", ollamaUrl:"http://localhost:11434"},
    {configured:{ollama:()=>true}}
  );
  assert.deepEqual(result,["ollama"]);
});
