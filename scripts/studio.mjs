import {margin,providers,workflow} from "./scenarios.mjs";
const el=id=>document.getElementById(id);
const panels=["commerce","ai","automation"];
let active;
function show(title,value,detail,code,warning=false){
  el("metric").textContent=title;
  el("answer").textContent=value;
  el("answer").classList.toggle("warning",warning);
  el("detail").textContent=detail;
  el("call").textContent=code;
}
function update(){
  if(active==="commerce"){
    const values=["price","ads","returns"].map(id=>{
      const input=el(id);
      input.previousElementSibling.value=id==="returns"?input.value+"%":"€"+input.value;
      return +input.value;
    });
    const m=margin(...values);
    show("Profit per order","€"+m.profit.toFixed(2),"Margin "+m.marginPct+"% · Net revenue €"+m.netRevenue.toFixed(2)+" · Costs €"+m.totalCosts.toFixed(2),
      m.profitBeforeAds<0?"Loss even with no ad spend":"Break-even ad spend €"+m.breakEvenCpa.toFixed(2),m.profit<0);
  }else if(active==="ai"){
    const list=providers(el("mode").value,el("local").checked,el("pii").checked,el("paid").checked);
    show("First eligible provider",list[0]||"No route",list.length?"Order: "+list.join(" → "):"No configured provider meets all the constraints. Try enabling Ollama.","selectProviders() · no inference",!list.length);
  }else{
    const review=el("review").checked;
    el("bypass").disabled=!review;
    const valid=workflow(review,el("bypass").checked).ok;
    show("Workflow validation",valid?"Valid":"Blocked",valid?"Approval permits sending. Rejection ends the run.":review?"The rejection branch reaches the HTTP step. End it instead.":"A direct path reaches HTTP without review.","validateDefinition() · no execution",!valid);
  }
}
function select(){
  const hash=location.hash.slice(1);
  if(active&&!panels.includes(hash))return;
  active=panels.includes(hash)?hash:"commerce";
  for(const key of panels){
    el(key).hidden=key!==active;
    document.querySelector('.tabs a[href="#'+key+'"]').setAttribute("aria-current",String(active===key));
  }
  update();
  if(panels.includes(hash)) el("labs").scrollIntoView();
}
el("controls").oninput=update;
el("controls").onreset=()=>requestAnimationFrame(update);
window.addEventListener("hashchange",select);
select();
