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
