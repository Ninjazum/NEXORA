# NEXORA roadmap

[Discuss a use case](https://github.com/Ninjazum/NEXORA/discussions) · [Pick a starter issue](https://github.com/Ninjazum/NEXORA/issues)

## In 1.3.0

- New interface: a map of what runs on its own and what waits for you, in light and dark.
- Strategy selection on real costs, with a published [benchmark](docs/TRADING-BENCHMARK.md).
- A [setup guide](docs/INTEGRATIONS.md) for every connected service, and verified backups.

## In 1.2.0

- [Operator guide](docs/GUIDE.md), screen gallery, architecture and [tour](docs/TOUR.md).
- Three interactive examples with shared application logic and regression tests.

## In 1.1.0

- English and Bulgarian interfaces for the dashboard and portal.
- Five read-only MCP tools, a browser playground and typed JavaScript libraries.
- A reproducible simulation shared between Strategy Lab, the API examples and MCP.

## Next contributions

| Area | How to help | What to verify |
| --- | --- | --- |
| [Currency conversion](https://github.com/Ninjazum/NEXORA/issues/1) | Compare direct and inverse rates | Equivalent inputs yield equal sizes and missing rates fail safely |
| [Workflow guide](https://github.com/Ninjazum/NEXORA/issues/2) | Document both paths of an approval | A user can reproduce the rejected path locally |
| [Chart accessibility](https://github.com/Ninjazum/NEXORA/issues/3) | Add an equity table | Keyboard navigation works in each preset |
| Localization | Provide the route, current label and preferred translation | Compare both language settings with synthetic data |

## Exploring

- More historical CSV formats with explicit time zones and reproducible validation errors.
- External TypeScript integration examples and tests with additional MCP clients.
- Independent reproduction of the sample results on Windows, Linux and macOS.

Priorities depend on user reports. Please remove keys, personal data and actual account details from all examples.
