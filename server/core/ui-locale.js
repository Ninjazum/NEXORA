// Translate only the static page and JS literal tokens. Never process customer
// records, submitted form values, URLs from requests, or executable expressions.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {tokenizer} from "acorn";

const root=fileURLToPath(new URL("../../public/",import.meta.url));
const strings=JSON.parse(fs.readFileSync(new URL("./ui-en.json",import.meta.url),"utf8"));
const phrase=/[А-Яа-яЍѝ]+(?:[ -][А-Яа-яЍѝ]+){0,24}/g;
export function english(text) {
  return text.replace(phrase,s=>strings[s]??s);
}
export function localizeModule(source) {
  let out="",from=0;
  for(const token of tokenizer(source,{ecmaVersion:"latest",sourceType:"module"})){
    if(!["template","string"].includes(token.type.label))continue;
    const raw=source.slice(token.start,token.end);
    if(!/[А-Яа-яЍѝ]|bg-BG/.test(raw))continue;
    // Keep locale-independent API keys and original regex literals intact.
    out+=source.slice(from,token.start)+english(raw).replaceAll("bg-BG","en-US");
    from=token.end;
  }
  return out+source.slice(from);
}
const modules=new Map();
for(const folder of ["js","portal"]) {
  const dir=path.join(root,folder);
  for(const file of fs.readdirSync(dir,{recursive:true})){
    if(file.endsWith(".js"))modules.set("/en/"+folder+"/"+file.split(path.sep).join("/"),{file:path.join(dir,file)});
  }
}
export function installLocale(app, indexHtml) {
  function page(req,res,html) {
    const lang=req.query.lang;
    const bg=lang==="bg" || (lang!=="en" && /(?:^|;\s*)nx_lang=bg(?:;|$)/.test(req.headers.cookie||""));
    if(lang==="bg"||lang==="en")res.cookie("nx_lang",lang,{maxAge:31536000000,sameSite:"lax",httpOnly:true});
    res.vary("Cookie").set("Cache-Control","private, no-store").type("html");
    res.send(bg?html:english(html).replace('lang="bg"','lang="en"').replace('type="module" src="/','type="module" src="/en/'));
  }
  app.get(["/","/index.html"],(req,res)=>page(req,res,indexHtml()));
  app.get(["/portal","/portal/","/portal/index.html"],(req,res)=>page(req,res,fs.readFileSync(path.join(root,"portal/index.html"),"utf8")));
  app.get("/en/*asset",(req,res)=>{
    const entry=modules.get(req.path);
    if(!entry)return res.sendStatus(404);
    const mtime=fs.statSync(entry.file).mtimeMs;
    if(entry.mtime!==mtime){
      entry.js=localizeModule(fs.readFileSync(entry.file,"utf8"));
      entry.mtime=mtime;
    }
    res.type("js").send(entry.js);
  });
}
