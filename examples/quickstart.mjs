import {examples} from "./library.mjs";
import assert from "node:assert/strict";
for(const [name,example] of Object.entries(examples)){
  const result=example.run(example.input);
  console.log(name,JSON.stringify(result,null,2));
  if(name==="backtest")assert.equal(result.trades,79);
  if(name==="risk-engine")assert.equal(result.lots,0.1);
  if(name==="ai-gateway")assert.deepEqual(result,["ollama"]);
  if(name==="agents")assert.equal(result.model.allowPaid,false);
  if(name==="automations")assert.ok(result.ok);
}
