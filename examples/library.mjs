import {TEMPLATES, backtestCandles} from "../packages/backtest/index.js";
import {sampleCandles} from "../scripts/market-data.mjs";
import {positionSize} from "../packages/risk-engine/index.js";
import {selectProviders} from "../packages/ai-gateway/index.js";
import {validateDefinition} from "../packages/automations/index.js";
import {AgentConfig} from "../packages/agents/index.js";

export const examples = {
  backtest: {
    title:"Strategy simulation", method:"backtestCandles",
    description:"Choose ema, rsi or donchian. All runs use the same 2,400 synthetic hourly candles. Risk is a percentage of simulated equity. Results are illustrative only.",
    input:{strategy:"donchian",riskPct:0.5},
    code:"backtestCandles(sampleCandles(), { ...TEMPLATES[2], riskPct: 0.5 }).stats",
    run({strategy,riskPct}) {
      const t=TEMPLATES[["ema","rsi","donchian"].indexOf(strategy)];
      if(!t)throw Error("Choose ema, rsi or donchian.");
      return backtestCandles(sampleCandles(),{...t,riskPct}).stats;
    }
  },
  "risk-engine":{
    title:"Position sizing",method:"positionSize",
    description:"Compare position sizes by changing the simulated stop price. Rates are keyed by currency pair. Contract sizes are examples only.",
    input:{symbol:"EURUSD",entry:1.10,stopLoss:1.09,riskAmount:100,accountCurrency:"USD"},
    code:"positionSize(input)",
    run(input){
      if(![input.entry,input.stopLoss,input.riskAmount].every(n=>Number.isFinite(n)&&n>0))throw Error("Enter positive finite prices and a risk amount.");
      return positionSize(input);
    }
  },
  "ai-gateway":{
    title:"Provider selection",method:"selectProviders",
    description:"Switch strict-offline to free-only. The sample marks Ollama and Gemini as configured. No request goes to either service.",
    input:{mode:"auto",privacy:"strict-offline",ollamaUrl:"http://localhost:11434",geminiTier:"free"},
    code:"selectProviders(input, { configured: { ollama: () => true, gemini: () => true } })",
    run:input=>selectProviders(input,{configured:{ollama:()=>true,gemini:()=>true}})
  },
  agents:{
    title:"Agent settings",method:"AgentConfig.parse",
    description:"Change autonomy to suggest or act, or try an invalid schedule. The schema validates settings and fills defaults without starting an agent.",
    input:{name:"Researcher",objective:"Summarize synthetic simulation results",autonomy:"observe"},
    code:"AgentConfig.parse(input)",run:input=>AgentConfig.parse(input)
  },
  automations:{
    title:"Workflow approval",method:"validateDefinition",
    description:"Remove the review step to see the approval check fail. The example only validates the graph. It never sends an HTTP request.",
    input:{trigger:{type:"manual"},steps:[
      {id:"review",type:"approval",config:{title:"Review report",else:"end"}},
      {id:"send",type:"http",config:{url:"https://example.org/report",method:"POST"}}
    ]},code:"validateDefinition(input)",run:validateDefinition
  }
};
