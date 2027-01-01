import {backtestCandles,TEMPLATES,type Candle} from "../packages/backtest/index.js";
import {AgentConfig,type AgentInput} from "../packages/agents/index.js";
import {validateDefinition,type Workflow} from "../packages/automations/index.js";
import {positionSize} from "../packages/risk-engine/index.js";
import {selectProviders} from "../packages/ai-gateway/index.js";
const bars:Candle[]=Array.from({length:300},(_,i)=>({t:1704067200000+i*3600000,o:2,h:3,l:1,c:2}));
const agent:AgentInput={name:"Analyst",objective:"Summarize the test run"};
const flow:Workflow={trigger:{type:"manual"},steps:[{type:"approval",id:"review",config:{title:"Review report"}}]};
console.log(backtestCandles(bars,TEMPLATES[0]).stats.trades,
  AgentConfig.parse(agent).autonomy,validateDefinition(flow).ok,
  positionSize({symbol:"EURUSD",entry:1.10,stopLoss:1.09,riskAmount:100}).lots,
  selectProviders({mode:"auto",privacy:"strict-offline",ollamaUrl:"http://localhost:11434"},{configured:{ollama:()=>true}}));
