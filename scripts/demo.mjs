import {backtestCandles,TEMPLATES} from "../packages/backtest/index.js";
import {readFileSync,writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {sampleCandles} from "./market-data.mjs";
const bars=sampleCandles();
const runs=TEMPLATES.map(template=>[0.25,0.5,1].map(riskPct=>{
  const {stats,curve}=backtestCandles(bars,{...template,riskPct});
  console.log(template.name,riskPct,stats.trades,stats.netPct);
  return {name:template.name,stats,curve:curve.map(x=>x.equity)};
}));
const path=fileURLToPath(new URL("../docs/demo.html",import.meta.url));
const template=readFileSync(new URL("./demo.template.html",import.meta.url),"utf8");
writeFileSync(path,template.replace("__RUNS__",JSON.stringify(runs)));
console.log("Open",path);
