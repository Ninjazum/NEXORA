# Changelog

## 1.2.1

- Use Nexora consistently in the assistant, search, voice controls, prompts, notices, documentation and visual tour. Existing skill grants and voice API clients retain their original identifiers.

Trading

- Backtest (`@xaozz/nexora-backtest` source 0.2.1, not yet on npm): a candle that opens beyond the stop fills at that worse open; the last candle can hit the stop or target; weekly bars start on Monday; RSI of a flat market is 50. Results can be lower than in 1.2.0.
- Strategy Lab optimisation no longer scores a trade with prices after its in-sample period.
- MetaTrader 5 CSV exports (separate date and time), decimal commas and the candle timeframe are recognised. Times without a zone are read as UTC. The higher-timeframe filter now also works on CSV data.
- Risk checks run again right before an order, so signals arriving together or a kill switch pressed during an AI review are respected. MT5 demo orders on their way count towards the limits, and the kill switch stops queued ones.
- MT5 demo: a strategy closes only its own positions, a partial close keeps the strategy, broker times are converted to real time, and the quote age limit from the settings is used. Resetting the paper account keeps the MT5 journal. An exit that fails while MT5 is offline is retried.

Business, SaaS and automations

- Month ends (31 January + 1 month = 28 February), the first payment no longer adds a free period, refunds lower the business result, and churn compares the same group of paying customers.
- A Stripe invoice that arrives before its checkout confirmation is retried instead of lost.
- Automations: step outputs above 4,000 characters no longer fail the step, a cancelled run stays cancelled, and a run interrupted while resuming continues after a restart.
- An approval that expired unanswered can be requested again. A rejected one stays rejected.

Connections ([setup guide](docs/INTEGRATIONS.md))

- Shopify: refunds send the idempotency key that API 2026-04 and later require. Large catalogs no longer exceed the query cost limit, and orders older than Shopify's 60-day window stay known. Updating a linked product no longer turns a live listing back into a draft. Missing permissions are shown when you connect.
- CJdropshipping: calls respect the limit of one per second, an early revoked token is renewed, cancelled or already sent items are not ordered again, and order numbers are unique across stores (`#1001` is now `#1001-<Shopify id>`).
- Meta ads: new campaigns include the fields required since v24, currencies without cents (JPY, HUF and others) use correct budgets, a failed creation leaves no half-made campaign and is never sent twice.
- TikTok ads: the daily report covers exactly 30 days and all pages.
- Claude: costs follow the model that answered and include cache writes. A cut-off tool request or a changed style no longer breaks the chat. Ollama gets a context window that fits the request.
- MCP: servers of the 2026-07-28 protocol work beside older ones, with paged tool lists and open event streams.
- Telegram: `/stop` works while the AI is still answering, a new bot can be connected without a restart, and conflicts with another program are explained. Discord reconnects after starting without internet, and `/pipeline` is for the owner only (set `DISCORD_OWNER_ID`).

Data safety

- A damaged JSON data file is copied aside before defaults are used. Database upgrades are applied completely or not at all.

## 1.2.0

- Redesigned the project site with eight local screenshots, an architecture diagram, a captioned walkthrough and a timestamped transcript.
- Added three in-browser experiments for order profit, AI routing and approval paths. The commerce server and site share one calculation module.
- Documented prerequisites and limitations by module. The five independent npm packages stay at 0.2.0.
- Added scenario regression tests and generated bundle checks. The release image is built from the published tag on manual dispatch.

## 1.1.0

- English dashboard and LeadPilot interface with a persistent Bulgarian option. Logs and some runtime messages can retain their original language.
- Local stdio MCP server for CSV analysis, backtesting, simulated sizing, workflow checks and Markdown summaries.
- Five TypeScript declaration sets in the 0.2.0 package archives, plus Node examples and an interactive browser playground.
- Container publishing workflow, public roadmap and community discussions.

## 1.0.0

First public release of the NEXORA workspace.

- Replay EMA, RSI and Donchian rules on a reproducible synthetic dataset in [Strategy Lab](https://ninjazum.github.io/NEXORA/demo.html).
- Install any of five independent JavaScript packages at version 0.1.0 from the release assets.
- Run the self-hosted dashboard with Node.js 22.13+ and npm.
- Explore the [starter issues](https://github.com/Ninjazum/NEXORA/issues) and [contribution guide](CONTRIBUTING.md).

The dashboard is primarily in Bulgarian. HOLO, external financial skill packs and their PDF generators require separate installations. Package APIs may change before their own 1.0 releases.
