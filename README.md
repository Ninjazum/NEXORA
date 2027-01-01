<picture><source media="(prefers-color-scheme: dark)" srcset="docs/assets/banner-dark.svg"><img src="docs/assets/banner.svg" alt="NEXORA. Does the routine work. Stops where you decide." width="1280"></picture>

# NEXORA

**v1.3.0** · [Български](README.bg.md) · [Website](https://ninjazum.github.io/NEXORA/) · [Live demo](https://ninjazum.github.io/NEXORA/demo.html) · [2-minute tour](https://ninjazum.github.io/NEXORA/assets/tour.mp4) · [Guide](docs/GUIDE.md) · [Releases](https://github.com/Ninjazum/NEXORA/releases)

NEXORA is a self-hosted workspace for one person who runs several things at once: testing trading strategies, a small online store, subscriptions and clients. It does the routine checks, prepares the next step and stops where a decision is yours. Everything runs on your computer with Node.js. Your data stays in a local folder.

[![Tour of seven NEXORA screens: the map, Strategy Lab, products, subscriptions, agents and Autopilot](docs/assets/tour.gif)](https://ninjazum.github.io/NEXORA/assets/tour.mp4)

**[▶ Watch the full tour](https://ninjazum.github.io/NEXORA/assets/tour.mp4)** · 2 min 8 s, captions, no sound

The home screen is a map. Each area is a line and its pages are the stops. A solid line runs on its own, a ring means it stops for your approval, and a dotted line is off or manual. The map draws the real Autopilot settings, so you always see what NEXORA may do without you. *The tour and the screenshots show sample data.*

![Home screen: four lines for trading, store, orders and advertising meet at the point where you decide](docs/assets/home.png)

## Who it helps

| You want to | NEXORA gives you | Where to look |
| --- | --- | --- |
| **Test a trading idea honestly** | Backtests with commission, spread, slippage and financing, a check on data the strategy has not seen, then trading with pretend money | [Trading](docs/GUIDE.md#trading) |
| **Run a small store** | Product research, real margin per order, price rules, Shopify drafts, supplier orders, returns | [Commerce](docs/GUIDE.md#commerce) |
| **Manage subscriptions and clients** | Plans, payments, MRR and churn, and a list of what to do today | [Business](docs/GUIDE.md#business) |
| **Use AI without losing control** | Local, free or paid models by your rules, a receipt for every answer, approval before actions | [Agents](docs/GUIDE.md#agents) |
| **Automate repeated work** | Workflows with approval steps, budgets, schedules and one emergency stop | [Automation](docs/GUIDE.md#automation-and-operations) |

## Start in three steps

You need [Node.js](https://nodejs.org) 22.13 or newer. No API keys and no accounts.

```sh
git clone https://github.com/Ninjazum/NEXORA.git
cd NEXORA
npm run setup
npm start
```

1. Open [127.0.0.1:7777](http://127.0.0.1:7777) and set an owner password. Or let one file do the install and the start: `start.bat` on Windows (double-click), `./start.sh` on macOS and Linux.
2. Choose English or Bulgarian with **EN/BG**, and a light or dark theme.
3. Follow **Where to start** on the home screen: Trading, Store, or Subscriptions and clients. Each route has four steps.

To try it without installing anything, open the [Strategy Lab demo](https://ninjazum.github.io/NEXORA/demo.html) or the [three small labs](https://ninjazum.github.io/NEXORA/#commerce) in your browser.

### Supported systems

| System | Checked on every change | What is different |
| --- | --- | --- |
| **Windows** | Windows Server 2025, x64 | Everything works, including one-click setup of MetaTrader 5 |
| **macOS** | Apple Silicon and Intel | MetaTrader 5 runs in Wine; you compile the bridge yourself |
| **Linux** | Ubuntu, x64 and ARM | The same as macOS. Docker and a [systemd service](deploy/nexora.service) are available |

"Checked" means the full test suite and a real first start and stop on GitHub's machines. The bridge has not been tried with a real MetaTrader 5 on macOS or Linux. [Details for each system](docs/DEVELOPMENT.md#systems).

## A closer look

### Strategy Lab: reasons to say no

![Strategy Lab refusing a strategy because it was tested on synthetic prices](docs/assets/lab.png)

The Lab tries 36 parameter sets on up to 12,000 candles and then checks the result on later data, in walk-forward windows and with Monte Carlo. A strategy must pass every criterion before it can run, and then it trades with pretend money. Above, a strategy that made money in simulation is refused: its profit factor is too low and its prices are synthetic.

We measured the Lab itself on market data its design never used (2024 to 2026, plus six extra markets). Strategies it accepted averaged **+0.08R per trade after costs**, against −0.10R with the previous version. R is the amount risked on a trade.

> **This does not prove a profit.** The 95 % interval is 0.00 to +0.16R, 4-hour strategies were slightly negative and nearly all tested markets were cryptocurrencies. Costs are assumptions you should replace with your broker's. Read the [method and weak spots](docs/TRADING-BENCHMARK.md). MT5 orders go to demo accounts only; trading on real accounts is blocked in the code.

### Store: from an idea to a margin

![Product pipeline with sample products from research to winner](docs/assets/pipeline.png)

Each product moves from research to a verified supplier, a Shopify draft, a test and a decision. NEXORA counts VAT, delivery, fees, returns and advertising before it calls something a profit. It creates drafts in Shopify, and putting a product on sale is your decision.

### Subscriptions: what to do today

![SaaS Manager with sample subscriptions](docs/assets/saas.png)

Plans, subscriptions and payments for what you sell, with MRR, churn and expected renewals. The daily list shows who owes money, whose trial is ending and which client may leave. Only payments you recorded or Stripe confirmed count as income.

### Autopilot: you set the limits

![Autopilot with three modes, engines and the emergency stop](docs/assets/autopilot.png)

Three modes: **Manual**, **Assisted** (actions wait for approval) and **Autonomous** (within limits and budgets). The global mode is a ceiling for every engine. One button stops all automation.

<details>
<summary>Dark theme</summary>

![Home screen in the dark theme](docs/assets/home-dark.png)

</details>

## Connect your services

Everything is optional. The [setup guide](docs/INTEGRATIONS.md) has the steps for each service.

| Service | Used for | Tested with |
| --- | --- | --- |
| Gemini | AI answers, free quota | The real service: text, structured answers, tool calls |
| Claude, Ollama | AI answers, paid or local | A mock server built from the documentation |
| Shopify, CJdropshipping | Products, orders, fulfilment | A mock server |
| Meta and TikTok ads | Campaign results, budgets, pausing | A mock server |
| Telegram | Messages and approvals in your chat | A mock server |
| Discord | Bot and notifications | Offline behaviour only |
| MCP | Tools from other servers | The official SDK server and a protocol mock |
| MetaTrader 5 | Quotes and demo orders | Simulated bridge messages |

"Mock server" means the code was checked against a local copy of the documented API, not with a real account. Start with a test store and a small limit. NEXORA creates CJ orders unpaid and Meta campaigns paused, so paying and starting stay your own steps.

## Safety

- The dashboard listens only on your computer and asks for a password. Two-factor sign-in is available.
- Keys you enter in the app are encrypted on disk and never sent back to the browser.
- Paid AI is off until you allow it. In strict offline mode only a local model can answer.
- Prices, refunds and advertising have hard limits. Anything above them waits for you.
- Backups are read back and checked after they are made. A damaged one never replaces the last good copy.

Found a weakness? See [SECURITY.md](SECURITY.md).

## Libraries

Run examples in the [browser playground](https://ninjazum.github.io/NEXORA/api.html) or use the registry commands below in your own project. Choose individual packages as needed.

~~~sh
npm install @xaozz/nexora-backtest @xaozz/nexora-risk-engine
npm install @xaozz/nexora-ai-gateway @xaozz/nexora-agents @xaozz/nexora-automations
~~~

All five npm packages include TypeScript declarations in 0.2.0. The identical [v1.1.0 archives](https://github.com/Ninjazum/NEXORA/releases/tag/v1.1.0) remain available for pinned installs. Each package README links its archive.

~~~sh
npm install https://github.com/Ninjazum/NEXORA/releases/download/v1.1.0/nexora-backtest-0.2.0.tgz
~~~

| Package | Scope |
| --- | --- |
| [@xaozz/nexora-backtest](packages/backtest) | Indicators, candle aggregation, rule checks and strategy simulation |
| [@xaozz/nexora-risk-engine](packages/risk-engine) | Symbol specifications, currency conversion and position sizing |
| [@xaozz/nexora-ai-gateway](packages/ai-gateway) | Provider selection based on privacy, availability and budget |
| [@xaozz/nexora-agents](packages/agents) | Agent configuration, schedules, model preferences and limits |
| [@xaozz/nexora-automations](packages/automations) | Workflow schema and validation of graph and approval paths |

## Developer tools

Run `npm run examples` to exercise the five APIs, `npm run typecheck` to check [the TypeScript example](examples/typed.ts), and `npm run docs:build` to rebuild the browser playground. See [the MCP setup guide](docs/MCP.md) for a local, read-only connection to Claude or another stdio client.

Build a local container with `docker build -t nexora:1.3.0 .` and run `docker run --name nexora-local -p 127.0.0.1:7777:7777 nexora:1.3.0`. See [container data and update notes](docs/DEVELOPMENT.md#container) before changing versions.

![Browser, server and MCP dependencies](docs/assets/architecture.svg)

Guides: [development](docs/DEVELOPMENT.md) · [contributing](CONTRIBUTING.md) · [roadmap](ROADMAP.md) · [starter issues](https://github.com/Ninjazum/NEXORA/issues?q=is%3Aissue+is%3Aopen+label%3A%22good+first+issue%22) · [discussions](https://github.com/Ninjazum/NEXORA/discussions)

## Tests

`npm test` runs 395 unit and integration tests against temporary local servers. `npm run check` looks for private files and credential patterns. CI runs both, and verifies that the demo and the playground can be rebuilt from source.

## Known limits

- NEXORA is made for one owner on one computer or private server, not for a team.
- On macOS and Linux the MetaTrader 5 bridge is untested with a real terminal, because MT5 itself is a Windows program that runs there through Wine.
- Logs, a few generated messages and some deep documentation ([Autopilot](docs/AUTOPILOT.md), [deployment](docs/DEPLOY.md)) are in Bulgarian.
- The 3D knowledge view needs the separate HOLO module, and some finance commands need separate skill packs. They are not in this repository. See [optional integrations](docs/DEVELOPMENT.md#optional-integrations).
- Trading tools are for research and simulation. Connected services can cost money or change your accounts.

[MIT license](LICENSE). Dependencies keep their own licenses.
