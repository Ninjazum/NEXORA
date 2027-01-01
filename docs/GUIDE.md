# NEXORA 1.3 · Operator guide

[Website](https://ninjazum.github.io/NEXORA/) · [Screens and transcript](TOUR.md) · [API playground](https://ninjazum.github.io/NEXORA/api.html) · [Developer guide](DEVELOPMENT.md)

## Choose a starting point

| Goal | Start here | What happens |
| --- | --- | --- |
| Explore without an account | [Labs](https://ninjazum.github.io/NEXORA/#commerce) | In-browser calculations and validation on sample inputs |
| Run your own workspace | Node.js 22.13+ and npm, then the commands below | The server creates local state and can contact configured services |
| Embed a function | [Five packages](../README.md#libraries) | Install only the JS modules you need. Version 0.2.0 includes declarations |
| Connect an assistant | [Local MCP](MCP.md) | Five tools over stdio with synthetic or inline data |

Extract a release into a new directory. From that directory run:

~~~sh
npm run setup
npm start
~~~

Open http://127.0.0.1:7777 and set an owner password. Pick EN or BG. Follow **Where to start** on the home screen, or use the sidebar search to find the screens below. Keep the first session in Manual mode with no credentials. Check Settings and Integrations before enabling any background job. Use a clean shell because the server can inherit credentials. Stop the local process with Ctrl+C. Each system also has its own [start and stop files](DEVELOPMENT.md#systems).

### Reading the status labels

- **Included** means the implementation ships in this release. Local examples use fixtures. A passing test does not certify third-party service availability.
- **Connected** means the adapter ships but the relevant account, permissions, model or hardware must be configured. Actions can change records or incur costs.
- **Experimental** marks research or assisted decisions that need independent review. This is a usage recommendation, not a feature flag.
- **External** means assets or tools are outside this source distribution. **Planned** means there is no supported workflow here.

## Architecture

![Runtime dependencies and boundaries](assets/architecture.svg)

The static site bundles selected pure functions. It does not need a dashboard session. The dashboard talks to the Node API, which owns persistence, schedules, the approval queue and external adapters. The separate MCP process imports libraries without starting the dashboard. The lines show dependencies, not shared sessions. See [module paths and build commands](DEVELOPMENT.md).

## Trading

**Included · Market, Builder, Backtesting, Risk, Journal.** Import timestamped OHLCV candles, check intervals and gaps, then define entry and exit conditions in Builder. Costs (commission, spread, slippage, financing) are charged per market. The defaults are assumptions. Set your broker’s own with `PUT /api/lab/costs/:symbol`; there is no screen for it yet. Compare trades, drawdown and net return against the same input. Inspect symbol specifications and conversion rates before interpreting position sizes. The journal tracks simulated activity and supports export.

**Included · Strategy Lab.** Save a strategy version, reserve unseen data and run optimization. Compare the out-of-sample and walk-forward results. Inspect Monte Carlo drawdowns and the validation criteria before forward testing. The [static demo](https://ninjazum.github.io/NEXORA/demo.html) has nine precomputed combinations. It cannot run your CSV. The [API example](https://ninjazum.github.io/NEXORA/api.html#backtest) recomputes from synthetic data.

**Experimental · Discovery, Portfolio, Runner and Bots.** Discovery generates candidates, evaluates holdout performance, stresses costs and records unsuccessful trials. Check the experiment count and how often the final set has been inspected. Compare portfolio exposure before deploying. Runner checks closed bars, multi-timeframe filters, opposite signals and trailing stops. Review the forward journal and stop a deployment if its inputs go stale. Validation cannot establish future profitability.

**Connected · Market Watch, Scanner, Calendar and TradingView.** Select a source and symbols. Check timestamps, market regime and news restrictions. A webhook can supply a signal to the risk pipeline. Keep webhook secrets private. Inspect the event log for a veto, limit or stale quote.

**Connected · MT5 demo only.** Compile [NexoraBridge.mq5](../mt5/NexoraBridge.mq5) in MetaEditor. Use a demo terminal, allow the local NEXORA address for WebRequest, enter the bridge token privately and verify symbol mapping and lot caps. Confirm the account mode before sending a paper test or demo order. The bridge refuses execution on real accounts. The terminal has independent network access.

## Commerce

**Included · Pipeline, Product Hunter, Pricing and Analytics.** Create a candidate, enter unit and shipping costs, check fees, VAT, returns and advertising. In the [margin lab](https://ninjazum.github.io/NEXORA/#commerce), change ads from €8 to €20. Profit on a €60 sale falls from €10.76 to −€1.24. This uses the same profit function as the server. It excludes any costs you did not model.

**Connected · Suppliers, Competitors, Stores and Launch.** Configure a test store and supplier. Match a product variant, verify destination-specific shipping and inventory, then review the proposed price against competitor caps. Inspect any generated description and the resulting Shopify draft before publishing. Competitor results depend on accessible catalog data.

**Connected · Orders, Fulfillment, Support and Returns.** Check payment status and address before approving a CJ order. CJ orders are created unpaid. Payment remains manual. Reconcile tracking in Shopify, review incoming support requests and check refund limits. A refund or price update can affect a real store. Use test accounts and verify webhook signatures.

## Advertising

**Connected · Ad accounts, Campaigns, Creative and A/B tests.** Connect the intended Meta or TikTok account with limited permissions. Match spend to products, inspect ROAS alongside product profit and compare creative variants. Review proposed pause and budget rules in Approvals. Inspect platform-specific capabilities before assuming that every action exists for both providers. A paused draft and an active paid campaign have different consequences.

**Experimental · Creative Studio.** Review generated copy, images, brand claims and platform policy checks yourself. External generation needs a configured provider. A local policy check cannot guarantee acceptance by an ad network.

## Agents

**Included · AI Gateway, Model Shelf and receipts.** Choose strict offline, free only, hybrid or paid access. [Try routing](https://ninjazum.github.io/NEXORA/#ai) before configuring keys. The simulation only returns eligible names. Check model availability and the usage receipt after a real request. Strict offline requires local Ollama and a downloaded model. A separate terminal or hosted MCP client may still communicate externally.

**Connected · Assistant, Brain, Research and Knowledge.** Configure Ollama, Gemini or Anthropic under Integrations. Start with a synthetic prompt. Inspect the provider, evidence links and stored memory. Research may require web access. Compare quotations with sources and review conflicting findings. Knowledge Galaxy visualizes stored knowledge. Check what is saved before using private material.

**Experimental · Agent Factory, Tasks, Decisions and Commander.** Define a narrow objective, allowed model, autonomy, schedule and spending ceiling. Start in observe mode. Inspect proposed tasks and receipts before approving a mission. Recheck recurring runs when data or permissions change. An agent definition alone does not run a job.

**Connected · Voice, Vision and notifications.** Configure local speech tools or a permitted provider, choose the input device and test mute. Use a single redacted frame in Vision. Verify the destination before allowing cloud analysis. Discord and Telegram require bot credentials and the correct channel or chat. Use a test channel first.

**External · HOLO, finance packs and local models.** The HOLO viewer, separately supplied financial skills, Python PDF generators and model weights are excluded. The Finance module has analysis, scoring and HTML reporting code. Available commands and reports depend on installed packs and data sources. See [optional setup](DEVELOPMENT.md#optional-integrations).

## Business

**Included · Business Hub, Launch, CRM and Prospects.** Create a business, assign a category budget and review its clients and opportunities. Track a sample lead and inspect proposed tasks. Verify source quality and permission before contacting anyone.

**Included / Connected · LeadPilot and SaaS Manager.** Create a test tenant. Submit an inquiry from its form, check the inbox and assignment, review a draft response, prepare a quote and schedule a visit. Verify tenant separation, exports and retention settings with synthetic data. Email, reminders and inbound services require separate setup. SaaS Manager opens with what to do today: money owed, trials ending, renewals and clients likely to leave.

**Connected · Billing.** Configure Stripe test credentials and webhook handling before testing checkout, subscriptions, the customer portal and reconciliation. Verify the payment state in the dashboard before granting access. Never expose a secret key in a browser example.

## Automation and operations

**Included · Workflow Builder and Autopilot.** Create a manual trigger, add human review, send approved work to the next step and end the rejection branch. [Validate both paths](https://ninjazum.github.io/NEXORA/#automation). Simulation does not authorize an external request.

| Mode | What to inspect |
| --- | --- |
| Manual | Explicit user actions and current connections |
| Assisted | Background analysis, synchronization and the approval queue |
| Autonomous | Enabled engines, budgets, limits and exceptions requiring review |

The global mode caps each engine. Inspect schedules and the execution log. Emergency Stop limits further automation. It cannot undo completed actions. Check third-party records separately. [Detailed controls in Bulgarian](AUTOPILOT.md).

**Connected · Plugins, skills and MCP connections.** Review manifests and code before enabling tools. Check permissions and approval prompts. The dashboard can connect to external MCP servers. The bundled [stdio server](MCP.md) is a separate read-only process.

**Included · Status, Validation, Network, Security and Settings.** Check live, simulated, limited and disconnected states separately. A healthy local server does not prove that a provider is reachable. Review the audit log and run validation after changing providers. Some logs and dynamic messages retain their source language.

**Backups.** Each backup is read back and checked. A failed one raises an alert and never replaces the last good copy.

**Deployment.** Use [container instructions](DEVELOPMENT.md#container) or [VPS notes in Bulgarian](DEPLOY.md). Preserve data, backups and the master key across upgrades. Test restoration in a separate directory. Restrict remote access and review [security guidance](../SECURITY.md).

**Planned / incomplete.** Historical upgrade notes mention desktop control and development tools. Those notes describe design work and do not establish feature availability in this release. Refer to the [roadmap](../ROADMAP.md) and [known limitations](upgrade/KNOWN-LIMITATIONS.md).
