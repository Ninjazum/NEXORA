// Temporary contract fixtures for optional, separately distributed integrations.
// No model, Python generator or third-party prompt is included or executed.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {after} from "node:test";

function write(root, file, body) {
  const p=path.join(root,file);
  fs.mkdirSync(path.dirname(p),{recursive:true});
  fs.writeFileSync(p,body);
}

export function holoFixture() {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),"nx-holo-"));
  after(()=>fs.rmSync(root,{recursive:true,force:true}));
  write(root,"holo.html",`<head></head><script type="importmap">{}</script>
<script type="module">
import('https://cdn.jsdelivr.net/npm/three@fixture');
fetch('/api/tree');
fetch('/api/state', { method:'POST', headers:{'Content-Type':'application/json'} });
</script>`);
  for(const name of ["vendor/vision_bundle.mjs","vendor/three.module.js","vendor/hand_landmarker.task",
    "vendor/wasm/vision_wasm_internal.wasm","props/apollo-11-module.glb","props/triceratops.glb"])
    write(root,name,"test fixture");
  return root;
}

export function pdfContract(pack) {
  const fields = pack==="trade" ? "ticker company_name technical fundamental thesis risk" :
    "token_symbol token_name technical tokenomics onchain sentiment thesis risk";
  return "import datetime, json, math, os, reportlab, sys\n" +
    ("date overall_score categories notes "+fields).split(" ").map(k=>'data.get("'+k+'")').join("\n");
}

export function financeFixture(root) {
  for (const [dir,id,count] of [["trading-skills","trade",15],["crypto-skills","crypto",14]]) {
    const base=path.join(root,dir);
    write(base,id+"/SKILL.md","# "+id);
    for(const role of ["technical","fundamental","sentiment","risk","thesis"])
      write(base,"agents/"+id+"-"+role+".md","# "+role+"\nUse evidence from the test data.");
    for(let i=0;i<count;i++) write(base,"skills/"+id+"-"+i+"/SKILL.md","# Example "+i);
    write(base,"scripts/generate_"+id+"_pdf.py",pdfContract(id));
  }
}
