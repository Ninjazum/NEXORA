import {backtestCandles,TEMPLATES} from "../packages/backtest/index.js";
import {readFileSync,writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
let seed=173, price=100;
const random=()=> (seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296;
const bars=Array.from({length:2400},(_,i)=>{
  const o=price;
  price*=1+0.0012*Math.sin(i/50)+0.014*(random()-0.5);
  return {t:Date.UTC(2025,0,1)+i*3600000,o,h:Math.max(o,price)+random()/3,l:Math.min(o,price)-random()/3,c:price,v:1};
});
const runs=TEMPLATES.map(template=>[0.25,0.5,1].map(riskPct=>{
  const {stats,curve}=backtestCandles(bars,{...template,riskPct});
  console.log(template.name,riskPct,stats.trades,stats.netPct);
  return {name:template.name,stats,curve:curve.map(x=>x.equity)};
}));
const path=fileURLToPath(new URL("../docs/demo.html",import.meta.url));
const template=readFileSync(new URL("./demo.template.html",import.meta.url),"utf8");
writeFileSync(path,template.replace("__RUNS__",JSON.stringify(runs)));
console.log("Open",path);
