import {calcProfit} from "../server/commerce/profit.js";
import {selectProviders} from "../packages/ai-gateway/index.js";
import {validateDefinition} from "../packages/automations/index.js";

export function margin(sellPrice,adCostPerSale,returnRatePct){
  return calcProfit({sellPrice,adCostPerSale,returnRatePct,productCost:22,shippingCost:5,vatPct:20});
}
export function providers(privacy,local,pii,paid){
  return selectProviders({mode:"auto",privacy,ollamaUrl:"http://localhost:11434",geminiTier:"free",allowPaid:paid},
    {configured:{ollama:()=>local,anthropic:()=>true,gemini:()=>true},pii,budgetLeft:()=>paid?1:0});
}
export function workflow(review,rejectToSend){
  const steps=[{id:"send",type:"http",config:{url:"https://example.org/report",method:"POST"}}];
  if(review) steps.unshift({id:"review",type:"approval",config:{title:"Review report",else:rejectToSend?"send":"end"}});
  return validateDefinition({trigger:{type:"manual"},steps});
}
