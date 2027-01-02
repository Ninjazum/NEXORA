# Changelog

## Unreleased

Windows, macOS and Linux

- `start.sh` and `stop.sh` for macOS and Linux, `start.command` to double-click on a Mac. The first run installs the dependencies and creates `.env`, as `start.bat` does.
- Every change is tested on Windows, macOS (Apple Silicon and Intel) and Linux (x64 and ARM), including a real first start and stop.
- Plugins did not load on Node.js 24, or when NEXORA or its data was in a folder behind a link. Fixed on every system.
- macOS: the memory gauge no longer counts reclaimable memory as used, Apple Silicon is recognised when recommending a local model, and a missing Python no longer opens Apple's developer tools window.
- MT5 Bridge page finds the official MetaTrader 5 package for macOS and Linux and copies the bridge there. Compiling stays manual. Not tested with a real terminal on those systems.

Store

- Competitor tracking: in stores with more than 1,000 products, of which NEXORA reads 1,000, a launch no longer shows an unrelated product as removed, and an old product is no longer shown as new. Removals are not reported for such stores, because NEXORA cannot tell them apart.
- A competitor store that answers with an empty catalog (password page, maintenance) keeps its last known products and shows an error, instead of reporting everything as removed.

## 1.3.0

Interface

- New interface. Each of the seven areas is a numbered, coloured line and its pages are the stops. The home screen maps Trading, Store, Orders and Advertising and shows where the current Autopilot policy lets a line run, stops it for approval or cuts it.
- Light and dark themes, following the system by default. Navigation drawer on phones.
- New logo, app icon and banners in the same transit-map style. Files and rules are in docs/assets/brand.
- Sofia Sans and JetBrains Mono are bundled, so the interface loads no fonts from Google.
- The English interface is rewritten as whole sentences instead of word-by-word phrases. Server errors, schedule names and the attention list follow the chosen language.
- "Where to start" on the home screen: a four-stop route for trading, a store or subscriptions. A stop is done only when the thing exists.
- Every field has a name for screen readers, and clicking a caption focuses its field. Clear messages when the server is not running or the 3D module is missing.
- Web research is reachable again at `#/deep-research`. It shared the `#/research` address with product research.
- SaaS Manager: switch between products and add a new one. Before, only the first product was shown.
- The README opens with a short animated tour, in English and in Bulgarian.
- The website, demo page, API playground, screenshots and both videos use the new design and sample data.
- Use Nexora consistently in the assistant, search, voice controls, prompts, notices, documentation and visual tour. Existing skill grants and voice API clients retain their original identifiers.

Trading

- Real costs: backtests, the Strategy Lab, Discovery and the paper account charge commission, spread, slippage and overnight financing per market instead of a flat 0.05R. The defaults are assumptions; set your broker's own with `PUT /api/lab/costs/:symbol`.
- Strategy Lab: up to 12,000 candles instead of 3,000–5,000; parameter sets are ranked with their neighbours, so one lucky result does not win; exits can let a profit run behind a trailing stop; the walk-forward trades must show a t-statistic of at least 1.5. Strategies validated earlier keep their status; validate them again to apply the new bar.
- On data the design never used, strategies accepted by the new Lab averaged +0.08R per trade after costs, against −0.10R for the previous gate. The gain over the previous gate is statistically clear; a profit as such is not (95 % interval 0.00 to +0.16R). Method, weak spots and numbers: [docs/TRADING-BENCHMARK.md](docs/TRADING-BENCHMARK.md).
- Paper trading: stops and targets are now checked every minute against closed candles. Before, without MT5 connected, they were only checked when a new signal arrived. A price past the stop fills there, not at the stop.
- Runner: indicators get enough candles to match the backtest; a strategy runs only on the timeframe it was validated on; one market without data no longer blocks the trailing stops of the others.
- Health Monitor: the allowed losing streak follows the strategy's validated win rate; a strategy you resume after an automatic pause is judged from that moment; long histories are no longer cut to 300 trades.
- New demo entries wait while an MT5 position has no stop loss.
- Backtest (`@xaozz/nexora-backtest` source 0.3.0, not yet on npm): a candle that opens beyond the stop fills at that worse open; the last candle can hit the stop or target; weekly bars start on Monday; RSI of a flat market is 50. Results can be lower than in 1.2.0.
- Strategy Lab optimisation no longer scores a trade with prices after its in-sample period.
- MetaTrader 5 CSV exports (separate date and time), decimal commas and the candle timeframe are recognised. Times without a zone are read as UTC. The higher-timeframe filter now also works on CSV data.
- Risk checks run again right before an order, so signals arriving together or a kill switch pressed during an AI review are respected. MT5 demo orders on their way count towards the limits, and the kill switch stops queued ones.
- MT5 demo: a strategy closes only its own positions, a partial close keeps the strategy, broker times are converted to real time, and the quote age limit from the settings is used. Resetting the paper account keeps the MT5 journal. An exit that fails while MT5 is offline is retried.

Store

- Profit reports: a refund no longer takes the VAT off twice. A fully refunded €120 order counted as −€20 revenue; it is now €0. The automatic supplier order check uses the same number.
- Product results, which decide when a product test wins or stops: discount codes are now deducted, and tax that a store adds on top of its prices is not deducted again. Products sold with a discount can show less profit than before.

Business, SaaS and automations

- Month ends (31 January + 1 month = 28 February), the first payment no longer adds a free period, refunds lower the business result, and churn compares the same group of paying customers.
- A Stripe invoice that arrives before its checkout confirmation is retried instead of lost.
- Automations: step outputs above 4,000 characters no longer fail the step, a cancelled run stays cancelled, and a run interrupted while resuming continues after a restart.
- Subscriptions you run by hand follow the calendar: an ended trial or a period unpaid for 3 days becomes overdue (Stripe subscriptions are still decided by Stripe). After the update, active clients whose payments you never recorded will show as overdue and leave MRR until you record a payment. Nobody is charged, blocked or written to.
- SaaS Manager shows what to do today (money owed, trials ending, renewals, open incidents, clients likely to leave), the real change of MRR against a daily record, and renewals expected in 30 days. The same list reaches the home screen and the assistant (`saas_overview`). New automation trigger: overdue subscription.
- Business Hub: real money month by month, fixed monthly income and costs that are written down by themselves (also for months when the computer was off), and a warning on the home screen when a budget passes 80 % or a business loses money three months in a row.
- LeadPilot: staff hear about a new customer also when there is no AI or the plan limit is reached. Before, nobody was told. Inquiries left without a draft get one when AI is back, and a second follow-up reminder on the same day is no longer lost.
- Automation runs whose job was cancelled are closed with the reason, and runs whose wake-up was lost continue.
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
- Every backup is read back and checked (checksums, database integrity). A failed one raises an alert, never replaces the last good copy, and is refused by `npm run restore` unless you add `--force`.
- Nightly housekeeping checks the live database and removes schedule history older than 14 days, which grew by more than 1,400 rows a day.

Memory

- Search finds other forms of a Bulgarian word, and automatic notes no longer lose the letter "s" from their titles.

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
