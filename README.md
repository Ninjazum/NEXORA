![NEXORA — Trading research, commerce and AI workflows](docs/assets/banner.svg)

# NEXORA

[Live demo](https://ninjazum.github.io/NEXORA/demo.html) · [Project website](https://ninjazum.github.io/NEXORA/) · [Releases](https://github.com/Ninjazum/NEXORA/releases) · [Starter issues](https://github.com/Ninjazum/NEXORA/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22)

A self-hosted Node.js workspace for replaying trading strategies, managing stores and running AI-assisted workflows. Keep the application on your machine or use the five libraries independently.

[Български](README.bg.md) · [Watch the 18-second demo](docs/assets/demo.mp4) · [Developer guide](docs/DEVELOPMENT.md) · [Contributing](CONTRIBUTING.md) · [Security](SECURITY.md)

## Try Strategy Lab offline

Download the source and open **[docs/demo.html](docs/demo.html)** in a browser. Switch between EMA crossover, RSI mean reversion and Donchian breakout. Then change the risk per trade and compare drawdown with net return.

![Strategy Lab with simulated Donchian trades](docs/assets/preview.png)

The demo contains nine precomputed runs on the same 2,400 synthetic hourly candles. It makes no network calls, reads no credentials and places no orders. Small samples and synthetic trends can produce misleading results. Run `npm run demo` to regenerate the page with the actual backtest engine.

## Run the application

Use Node.js 22.13+ and npm. From the repository root, install the locked dependencies with one command.

```sh
npm run setup
```

Start the server with `npm start` and visit [127.0.0.1:7777](http://127.0.0.1:7777). Set an owner password on first use. Windows users can also run `start.bat`. Use a free port if another instance is running. The app defaults to Bulgarian and parts of the interface and documentation are Bulgarian only.

No API keys are needed to open the dashboard. For integrations, copy [.env.example](.env.example) to `.env` and configure only the services you intend to use. The full server can use credentials from your shell and reach external services. Use the HTML demo for a fully isolated preview.

## Workflows

| Area | What you can do |
| --- | --- |
| Research | Import candles, compare strategy versions and inspect out-of-sample results. Use the paper journal before considering any external integration. |
| Commerce | Explore supplier costs, estimate margins and review Shopify drafts. Store and supplier actions require separate accounts. |
| AI | Route requests between Ollama, Gemini and Anthropic according to configured privacy and spending preferences. |
| Automation | Define triggers and steps, validate branches and simulate a run before enabling actions. |

The optional HOLO viewer, external financial skill packs and their Python PDF generators are distributed separately. They are absent from this repository. Historical upgrade notes describe the larger installation. See [integration boundaries](docs/DEVELOPMENT.md#optional-integrations).

## Libraries

Each package has an ES module entry point, a local installation example and an MIT license. Install a package directly from the [GitHub release](https://github.com/Ninjazum/NEXORA/releases/tag/v1.0.0). Each package README includes the exact command and an example. The package names in imports are the names inside the archives.

~~~sh
npm install https://github.com/Ninjazum/NEXORA/releases/download/v1.0.0/nexora-backtest-0.1.0.tgz
~~~

| Package | Scope |
| --- | --- |
| [@xaozz/nexora-backtest](packages/backtest) | Indicators, candle aggregation, rule checks and strategy simulation |
| [@xaozz/nexora-risk-engine](packages/risk-engine) | Symbol specifications, currency conversion and position sizing |
| [@xaozz/nexora-ai-gateway](packages/ai-gateway) | Provider selection based on privacy, availability and budget |
| [@xaozz/nexora-agents](packages/agents) | Agent configuration, schedules, model preferences and limits |
| [@xaozz/nexora-automations](packages/automations) | Workflow schema and validation of graph and approval paths |

## Verification

Run `npm test` for unit and integration tests. Run `npm run check` in a Git checkout to inspect tracked paths and common credential patterns. CI runs both checks and verifies that the demo can be regenerated.

The [MIT license](LICENSE) covers the project source. Dependencies retain their own licenses. Trading tools are for research and simulations. External integrations may incur costs or change account data.
