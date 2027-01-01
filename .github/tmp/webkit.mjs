import { webkit, chromium } from "playwright";
import { AREAS } from "../../public/js/nav.js";
const b = await (process.env.ENGINE === "chromium" ? chromium : webkit).launch();
const p = await b.newPage({ viewport: { width: 1280, height: 800 } });
const errs = []; let at = "start";
p.on("pageerror", (e) => errs.push(at + ": " + e.message));
p.on("console", (m) => m.type() === "error" && errs.push(at + " console: " + m.text() + " " + m.location().url));
await p.goto("http://127.0.0.1:7777/");
await p.fill("#auth-pw", "test-password-123"); await p.fill("#auth-pw2", "test-password-123");
await p.click("form .btn.primary, .auth-card .btn.primary");
await p.waitForSelector("#auth-pw", { state: "detached", timeout: 15000 });
const routes = AREAS.flatMap((a) => a.groups.flatMap((g) => g.pages.map((x) => x.r)));
for (const r of routes) { at = r; await p.evaluate((h) => (location.hash = "#/" + h), r); await p.waitForTimeout(500); }
console.log(routes.length, "pages,", errs.length, "errors"); console.log([...new Set(errs)].join("\n"));
await p.evaluate(() => (location.hash = "#/home")); await p.waitForTimeout(1500);
await p.screenshot({ path: "home.png" });
await b.close();
