import test from "node:test";
import assert from "node:assert/strict";
import {margin,providers,workflow} from "../../scripts/scenarios.mjs";
test("Store example includes VAT, fees, returns and advertising",()=>{
  assert.equal(margin(60,8,4).profit,10.76);
  assert.equal(margin(60,20,4).profit,-1.24);
  assert.throws(()=>margin(-1,0,0));
});
test("Routing respects offline availability, personal data and budget",()=>{
  assert.deepEqual(providers("strict-offline",false,false,true),[]);
  assert.deepEqual(providers("hybrid",true,true,true),["ollama","anthropic"]);
  assert.deepEqual(providers("hybrid",false,true,false),[]);
  assert.deepEqual(providers("free-only",true,false,true),["gemini","ollama"]);
});
test("Approval must cover every path",()=>{
  assert.equal(workflow(true,false).ok,true);
  assert.equal(workflow(true,true).ok,false);
  assert.equal(workflow(false,false).ok,false);
});
