// The Python command of this system. On a Mac without Apple's command line tools /usr/bin/python3 is only a stub that
// opens an "install developer tools" window when it is run, so it is skipped there: null means "no Python".
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";

export function pythonCommand({ platform = process.platform, searchPath = process.env.PATH || "", exists = fs.existsSync, hasTools = () => spawnSync("/usr/bin/xcode-select", ["-p"], { timeout: 5000 }).status === 0 } = {}) {
  if (platform === "win32") return "python";
  if (platform !== "darwin") return "python3";
  const found = searchPath.split(":").filter(Boolean).map((d) => path.posix.join(d, "python3")).find((f) => exists(f));
  if (!found) return null;
  return found !== "/usr/bin/python3" || hasTools() ? found : null;
}
