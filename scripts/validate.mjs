// npm run validate — the same read-only checks from the command line (on the VPS: docker compose exec nexora npm run validate).
// When NEXORA is running, use Контрол › Production Validation instead: that process sees the MT5 bridge and owns the data files.
import { config } from "../server/config.js";

const port = Number(process.env.PORT) || config.port || 7777;
try {
  const r = await fetch(`http://127.0.0.1:${port}/api/health`, { signal: AbortSignal.timeout(1500) });
  if (r.ok) {
    console.log(`\n  NEXORA работи на порт ${port} — пусни проверката от Контрол › Production Validation\n  (или спри сървъра и пусни npm run validate отново).\n`);
    process.exit(2);
  }
} catch {}

const { runValidation, reportMarkdown } = await import("../server/validation.js");
const { probeAi } = await import("../server/ai.js");
const { voiceStatus } = await import("../server/voice.js");
const rep = await runValidation({ deps: { probeAi, voiceStatus: () => voiceStatus({ withRemote: true }) }, trigger: "CLI", store: false });
console.log("\n" + reportMarkdown(rep) + "\n");
process.exit(rep.totals.fail ? 1 : 0);
