# Developer guide

## Architecture

The browser loads static assets from `public/`. The Node entry point in `server/index.js` starts the API and background work. Configuration lives in `server/config.js`. SQLite and JSON files are written under `data/` by default.

| Change | Application adapter | Library |
| --- | --- | --- |
| Backtest rules | server/trading/backtest.js | packages/backtest |
| Position sizing | server/trading/risk.js | packages/risk-engine |
| Model routing | server/ai-gateway.js | packages/ai-gateway |
| Agent setup | server/core/agent-factory.js | packages/agents |
| Workflow validation | server/automation/engine.js | packages/automations |

The adapters import local ES modules, so working on the app does not depend on owning an npm scope. The root package is private to prevent accidental npm publication. Each library has its own manifest. Check its README for a runnable example.

## Browser labs

The [operator guide](GUIDE.md) describes the runtime boundaries. Edit scripts/scenarios.mjs for the sample assumptions and scripts/studio.mjs for the controls. Both commerce adapters import server/commerce/profit.js. Run npm run docs:build and commit both generated JavaScript files. Open docs/index.html locally. Move ad cost to €20, disable Ollama in strict offline mode and test the rejection bypass. Expect a loss, no route and a blocked workflow.

## Local checks

```sh
npm run setup
node --test tests/unit/packages.test.js tests/unit/trading.test.js
npm test
npm run demo
git diff -- docs/demo.html
npm run check
```

The check command requires Git and staged or tracked files. Tests start temporary loopback servers and use mock providers. Run in a clean shell without production credentials. Test duration depends on network timeouts and machine load.

To change the demo dataset, edit the seed or generator in `scripts/demo.mjs`. For layout changes, edit `scripts/demo.template.html`. Regenerate the page, open it locally and check the nine combinations. Refresh the preview image and video if the displayed results change.

## Optional integrations

External packs are excluded from the public tree. Set `NEXORA_SKILL_ROOTS` to trusted local directories for optional financial guidance. Review scripts separately before authorizing any execution. The HTML reporting path is available without the optional PDF generators. Set `NEXORA_HOLO_DIR` to a separately obtained compatible HOLO installation containing holo.html, vendor and props. Without assets the viewer is unavailable and validation may report warnings.

The synthetic files in `tests/fixtures.js` exercise import, change detection, serving and approval behavior. They do not test third-party model inference, gesture recognition or real PDF rendering.

## Packaging

Run `npm pack --dry-run --ignore-scripts` inside each package folder. Check the file list and install a local tarball into an empty project before releasing. Verify scope ownership, registry availability, license rights and version numbers before any publication. This repository does not publish to npm automatically.

See [deployment notes in Bulgarian](DEPLOY.md) for additional hosting configuration. Start with a local instance and review production settings independently.

## Container

The tagged image is built for Linux x86-64 by the container workflow. The GHCR path is ghcr.io/ninjazum/nexora:1.3.0. Registry permissions may require a signed-in account. You can also build from the tagged Dockerfile. Bind the dashboard to loopback during setup.

~~~sh
docker run --name nexora-local -p 127.0.0.1:7777:7777 -v nx-data:/data -v nx-backups:/backups -v nx-keys:/keys ghcr.io/ninjazum/nexora:1.3.0
~~~

Keep the three volumes across upgrades. Back up the master key separately from data. Never reuse live data for a demo.

## Localization

The default dashboard and portal load English modules from /en/. The original static files remain available in Bulgarian. The server translates literal tokens with a local catalog. Known dynamic status labels are localized in the rendered view. Whole sentences live in server/core/ui-en-text.json and server messages in server/core/ui-en-messages.json. What is missing there falls back to the phrase lists in server/core/ui-en.json and public/en-labels.json. Verify both languages after a change. Original records keep their stored language.

The initial catalog used the Bulgarian to English Argos 1.9 model based on OPUS-MT by Jörg Tiedemann and Santhosh Thottingal (2020). The model is not bundled. The playground includes Zod under its MIT license with the notice embedded in the bundle.
