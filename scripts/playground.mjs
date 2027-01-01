import {examples} from "../examples/library.mjs";
const $=id=>document.getElementById(id);
let selected;
function run(){
  try{
    const result=selected.run(JSON.parse($("input").value));
    $("output").textContent=JSON.stringify(result,null,2);
    $("result").textContent=result?.ok===false?"Validation failed":"Result";
  }catch(e){
    $("result").textContent="Check your input";
    $("output").textContent=e.message;
  }
}
function reset(){
  $("input").value=JSON.stringify(selected.input,null,2);
  run();
}
function load(){
  const key=Object.hasOwn(examples,location.hash.slice(1))?location.hash.slice(1):"backtest";
  selected=examples[key];
  $("title").textContent=selected.title;
  $("summary").textContent=selected.description;
  $("method").textContent=selected.code;
  $("install").textContent="npm install @xaozz/nexora-"+key;
  $("source").href="https://github.com/Ninjazum/NEXORA/tree/v1.2.1/packages/"+key;
  for(const a of $("tabs").children)a.setAttribute("aria-current",String(a.hash==="#"+key));
  reset();
}
for(const key of Object.keys(examples)){
  const a=document.createElement("a");
  a.href="#"+key;
  a.textContent=key;
  $("tabs").append(a);
}
window.addEventListener("hashchange",load);
$("run").onclick=run;
$("reset").onclick=reset;
load();
