// Translate only the static page and JS literal tokens. Never process customer
// records, submitted form values, URLs from requests, or executable expressions.
import fs from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {tokenizer} from "acorn";

const root=fileURLToPath(new URL("../../public/",import.meta.url));
const strings=JSON.parse(fs.readFileSync(new URL("./ui-en.json",import.meta.url),"utf8"));
const phrase=/[А-Яа-яЍѝ]+(?:[ -][А-Яа-яЍѝ]+){0,24}/g;
// Whole texts come first (ui-en-text.json), so a sentence reads like a sentence. What is not there falls back to
// the phrase dictionary (ui-en.json), which covers fragments and keeps new screens translated.
const whole=JSON.parse(fs.readFileSync(new URL("./ui-en-text.json",import.meta.url),"utf8"));
const bulgarian=/[А-Яа-яЍѝ]/;
const markup=/(<[a-zA-Z\/!][^<>]*>?|^[^<>]*["'][^<>]*>|\n|\\n)/;
const attribute=/((?:title|placeholder|aria-label|alt|label|content)=")([^"<>]*)/g;
const before=/^[^A-Za-zА-Яа-яЍѝ0-9„“(%@#&{\/\[]+/, after=/[\s·:.…,;—–→-]+$/;
const phrases=s=>s.replace(phrase,x=>strings[x]??x);
function sentence(text) {
  const head=before.exec(text)?.[0]??"";
  const rest=text.slice(head.length);
  const body=rest.slice(0,rest.length-(after.exec(rest)?.[0].length??0));
  return Object.hasOwn(whole,body)?head+whole[body]+rest.slice(body.length):phrases(text);
}
const attributes=s=>s.replace(attribute,(_,name,value)=>name+(bulgarian.test(value)?sentence(value):value));
export function english(text) {
  return text.split(markup).map((part,i)=>{
    if(!part||!bulgarian.test(part))return part;
    return i%2||/\w="/.test(part)?phrases(attributes(part)):sentence(part);
  }).join("");
}
export function localizeModule(source) {
  let out="",from=0;
  for(const token of tokenizer(source,{ecmaVersion:"latest",sourceType:"module"})){
    if(!["template","string"].includes(token.type.label))continue;
    const raw=source.slice(token.start,token.end);
    if(!/[А-Яа-яЍѝ]|bg-BG/.test(raw))continue;
    // Keep locale-independent API keys and original regex literals intact.
    // a string token includes its quotes, a template token does not
    const text=token.type.label==="string"?raw[0]+english(raw.slice(1,-1))+raw.at(-1):english(raw);
    out+=source.slice(from,token.start)+text.replaceAll("bg-BG","en-US");
    from=token.end;
  }
  return out+source.slice(from);
}
// Messages the server composes at run time: errors and the "needs attention" list. "{}" stands for a value, which is
// kept as it is unless it is itself one of these messages.
const messages=JSON.parse(fs.readFileSync(new URL("./ui-en-messages.json",import.meta.url),"utf8"));
const patterns=Object.entries(messages).filter(([bg])=>bg.includes("{}"))
  .sort(([a],[b])=>b.replaceAll("{}","").length-a.replaceAll("{}","").length)
  .map(([bg,en])=>({match:new RegExp("^"+bg.split("{}").map(x=>x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&")).join("([^]*?)")+"$"),en}));
export function englishMessage(text) {
  if(typeof text!=="string"||text.length>2000||!bulgarian.test(text))return text;
  if(Object.hasOwn(messages,text))return messages[text];
  for(const {match,en} of patterns){
    const values=match.exec(text)?.slice(1);
    if(values)return en.replace(/\{\}/g,()=>englishMessage(values.shift()));
  }
  return text;
}
// Several messages joined in one line: "Client owes 29 € — 4 days past due"
function englishList(text) {
  const en=englishMessage(text);
  return en===text&&typeof text==="string"?text.split(/( — | · )/).map(englishMessage).join(""):en;
}
// Names the server gives to its own things (schedules, stages, depths, sources) and its errors. Only these fields, never free text.
const NAMES=new Set(["label","source"]), TEXTS=new Set(["error","why","cpp","python","install","headline"]);
const englishName=s=>Object.hasOwn(messages,s)?messages[s]:s.startsWith("график · ")?englishMessage(s):s;
function englishNames(value,depth=0) {
  if(!value||typeof value!=="object"||depth>8)return value;
  if(Array.isArray(value))return value.map(x=>englishNames(x,depth+1));
  if(Object.getPrototypeOf(value)!==Object.prototype)return value;
  return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,k==="bullets"&&Array.isArray(v)?v.map(englishMessage):typeof v!=="string"?englishNames(v,depth+1):TEXTS.has(k)?englishMessage(v):NAMES.has(k)?englishName(v):v]));
}
// The English interface asks for this with a header, so API clients and webhooks get the original messages.
function englishReplies(req,res,next) {
  if(req.headers["x-nexora-lang"]!=="en")return next();
  const json=res.json.bind(res);
  res.json=body=>{
    if(Array.isArray(body?.attention))body={...body,attention:body.attention.map(a=>({...a,area:englishMessage(a.area),text:englishList(a.text)}))};
    if(Array.isArray(body?.actions))body={...body,actions:body.actions.map(a=>a?.title&&a.why?{...a,title:englishMessage(a.title),why:englishList(a.why)}:a)};
    return json(englishNames(body));
  };
  next();
}
const modules=new Map();
for(const folder of ["js","portal"]) {
  const dir=path.join(root,folder);
  for(const file of fs.readdirSync(dir,{recursive:true})){
    if(file.endsWith(".js"))modules.set("/en/"+folder+"/"+file.split(path.sep).join("/"),{file:path.join(dir,file)});
  }
}
export function installLocale(app, indexHtml) {
  app.use("/api",englishReplies);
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
