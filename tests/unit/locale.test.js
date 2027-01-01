import {test} from "node:test";
import assert from "node:assert/strict";
import {parse,tokenizer} from "acorn";
import fs from "node:fs";
import {english,localizeModule} from "../../server/core/ui-locale.js";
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
