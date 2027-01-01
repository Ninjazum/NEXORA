import {build} from "esbuild";
import {readFileSync} from "node:fs";
const license=readFileSync("node_modules/zod/LICENSE","utf8").replaceAll("\r","");
await build({entryPoints:["scripts/playground.mjs","scripts/studio.mjs"],bundle:true,minify:true,platform:"browser",
  target:"es2020",outdir:"docs/assets",banner:{js:"/*! Zod\n"+license+" */"}});
