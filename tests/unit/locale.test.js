import {test} from "node:test";
import assert from "node:assert/strict";
import {parse,tokenizer} from "acorn";
import fs from "node:fs";
import {english,englishMessage,localizeModule} from "../../server/core/ui-locale.js";
test("English UI preserves expressions and compiles every localized module",()=>{
  assert.equal(english("Начало"),"Home");
  assert.equal(localizeModule('const x=/Днес/;'), 'const x=/Днес/;');
  for(const name of fs.readdirSync("public",{recursive:true})){
    if(!name.endsWith(".js"))continue;
    const source=localizeModule(fs.readFileSync("public/"+name,"utf8"));
    const opts={ecmaVersion:"latest",sourceType:"module"};
    parse(source,opts);
    for(const token of tokenizer(source,opts)) {
      if(["template","string"].includes(token.type.label))assert.doesNotMatch(source.slice(token.start,token.end),/[А-Яа-яЍѝ]/,name);
    }
  }
});

test("whole sentences win over the phrase dictionary and keep markup and punctuation",()=>{
  assert.equal(localizeModule("const t=`Разход днес: ${x}`, s=\"Запази\";"),"const t=`Spent today: ${x}`, s=\"Save\";");
  assert.equal(english('<b title="Режим на търговията">НОВ ТОКЕН</b>'),'<b title="Trading mode">NEW TOKEN</b>');
});
test("server messages are translated and their values are kept",()=>{
  assert.equal(englishMessage("Грешна парола."),"Wrong password.");
  assert.equal(englishMessage("Няма канал „новини“. Налични: общ, sales"),"There is no channel “новини”. Available: общ, sales");
  assert.equal(englishMessage("Режим MT5 DEMO, но мостът не е готов: EA не е свързан"),"MT5 DEMO mode, but the bridge is not ready: the EA is not connected");
  assert.equal(englishMessage("график · Пазарен скенер"),"schedule · Market scanner");
  assert.equal(englishMessage("Бележка на клиента"),"Бележка на клиента");
});
test("the English catalogs stay consistent with the Bulgarian originals",()=>{
  const read=n=>JSON.parse(fs.readFileSync("server/core/"+n,"utf8"));
  for(const [bg,en] of Object.entries(read("ui-en-text.json"))){
    for(const mark of ['"',"'","`","\\","${"])assert.equal(en.split(mark).length,bg.split(mark).length,bg);
  }
  for(const [bg,en] of Object.entries(read("ui-en-messages.json")))assert.equal(en.split("{}").length,bg.split("{}").length,bg);
});
