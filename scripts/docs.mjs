import {build} from "esbuild";
import {readFileSync} from "node:fs";
const license=readFileSync("node_modules/zod/LICENSE","utf8").replaceAll("\r","");
await build({entryPoints:["scripts/playground.mjs"],bundle:true,minify:true,platform:"browser",
  target:"es2020",outfile:"docs/assets/playground.js",banner:{js:"/*! Zod\n"+license+" */"}});
