# Changelog

## Unreleased

- New interface. Each of the seven areas is a numbered, coloured line and its pages are the stops. The home screen maps Trading, Store, Orders and Advertising and shows where the current Autopilot policy lets a line run, stops it for approval or cuts it.
- Light and dark themes, following the system by default. Navigation drawer on phones.
- Sofia Sans and JetBrains Mono are bundled, so the interface loads no fonts from Google.
- The English interface is rewritten as whole sentences instead of word-by-word phrases. Server errors, schedule names and the attention list follow the chosen language.
- "Where to start" on the home screen: a four-stop route for trading, a store or subscriptions. A stop is done only when the thing exists.
- Every field has a name for screen readers, and clicking a caption focuses its field. Clear messages when the server is not running or the 3D module is missing.
- Web research is reachable again at `#/deep-research`. It shared the `#/research` address with product research.

## 1.2.1

- Use Nexora consistently in the assistant, search, voice controls, prompts, notices, documentation and visual tour. Existing skill grants and voice API clients retain their original identifiers.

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
