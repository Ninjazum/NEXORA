# NEXORA 1.2 · Screen tour

[Watch the captioned walkthrough](https://ninjazum.github.io/NEXORA/assets/tour.mp4) · 2 min 08 s · Silent, eight seconds per screen.

## 00:00 · Start locally

Run npm run setup, then npm start. Open 127.0.0.1:7777 and set an owner password. This dashboard has no linked accounts.

## 00:08 · Replay a strategy

Strategy Lab on the site replays nine saved runs. Compare drawdown across risk settings. All runs use the same synthetic prices.

## 00:16 · Test unseen data

In the installed lab, reserve data for validation. Compare walk-forward results before running a strategy on paper. MT5 orders are demo only.

## 00:24 · Check a product

Track an idea through research and supplier checks. Verify delivery cost and availability before creating a Shopify draft.

## 00:32 · Model one order

A €60 sale includes €10 VAT. Subtract the product, shipping, fees, expected returns and €8 in ads. The example leaves €10.76.

## 00:40 · Find the limit

Move advertising to €20. The same order now loses €1.24. At €18.76 in ad spend the model breaks even.

## 00:48 · Choose a provider

The gateway filters configured providers by privacy, availability and budget. A local model needs a running Ollama service.

## 00:56 · Keep it local

In Strict offline mode, turn off local Ollama. With no eligible model the selector returns an empty list. No cloud fallback occurs.

## 01:04 · Compare routes

Select Hybrid with Ollama enabled. Mark the input as personal. The free Gemini route drops out. A paid fallback needs a budget.

## 01:12 · Check the graph

An approval step gates the outgoing HTTP request. Approval allows the next step. Rejection ends the workflow.

## 01:20 · Test rejection

Enable Send even if rejected. Now one path bypasses approval and validation fails. The browser never actually posts a report.

## 01:28 · Review actions

On the server, inspect pending approvals, limits and schedules. Start with manual mode before connecting external accounts.

## 01:36 · Separate budgets

Use the Business Hub to review work by business. LeadPilot tracks customer inquiries, quotes and visits.

## 01:44 · Define an agent

Choose an objective, model policy and autonomy level. Review the proposed actions before enabling recurring jobs.

## 01:52 · Try the code

Edit a library input in the API playground. For MCP, follow docs/MCP.md to run the five read-only tools locally.

## 02:00 · Explore NEXORA

Open the module guide for prerequisites and limits. Try the simulations before connecting a service. github.com/Ninjazum/NEXORA
