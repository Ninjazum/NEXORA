// Check the publishable Git file list. Local ignored files stay private.
import {execFileSync} from "node:child_process";
import {readFileSync} from "node:fs";
const files=execFileSync("git",["ls-files","-z"],{encoding:"utf8"}).split("\0").filter(Boolean);
if (!files.length) throw Error("Stage the source tree before checking.");
const blocked=/(^|\/)(data|backups|node_modules|volumes|\.claude|references|keys)(\/|$)|(^|\/)(\.npmrc|\.env(?!\.(production\.)?example$))|\.(db(-shm|-wal)?|sqlite3?|pem|p12|key|log|zip|tgz)$/i;
const tokens=/-----BEGIN (?:\w+ )?PRIVATE KEY-----|sk-ant-(?!test-)[\w-]{20,}|gh[pousr]_[\w-]{30,}|github_pat_[\w_]{40,}|AIza[\w-]{30,}|AQ\.(?!test)[\w-]{32,}|shp(at|ca|ss)_[a-f0-9]{32}|xox[baprs]-[\w-]{20,}|\b\d{8,12}:AA[\w-]{30,}|[MN][\w-]{23,25}\.[\w-]{6}\.[\w-]{27,}|AKIA[A-Z0-9]{16}|\bEAA[\w-]{60,}/;
const issues=[];
for(const f of files){
  if(blocked.test(f)){issues.push(f);continue}
  if(/\.(png|mp4)$/.test(f))continue;
  const text=readFileSync(f,"utf8");
  const scanned = f==="tests/integration/regression.test.js"
    ? text.replace("123456789:"+"AAtestTokenTestTokenTestTokenTest1234","fixture") : text;
  if(tokens.test(scanned)||/^DISCORD_\w+_ID=\d+/m.test(text)||/^(?:\w+_KEY|\w+_TOKEN)=(?!PASTE_)\S+/m.test(text))issues.push(f);
}
if(issues.length)throw Error("Review possible private files or credentials in "+issues.join(", "));
console.log("Checked",files.length,"tracked paths for private files and common credential patterns.");
