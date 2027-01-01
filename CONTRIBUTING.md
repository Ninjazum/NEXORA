# Contributing to NEXORA

Start with [the developer guide](docs/DEVELOPMENT.md). Good first contributions include an indicator test with a hand-calculated result, a translation for a Bulgarian-only view or a minimal workflow example.

1. Fork the repository, create a branch and run `npm run setup`.
2. Reproduce the issue with synthetic inputs. Add a failing test before the fix where practical.
3. Keep reusable logic in the matching package. Keep database access, network calls and credentials in the application.
4. Run `npm test`. For changes to the backtest engine, regenerate the demo with `npm run demo` and review any output differences.
5. Stage your intended files, run `npm run check` and inspect `git diff --cached`. Exclude personal data, credentials, real orders and account exports.
6. Describe the behavior, reproduction steps and checks in your pull request. Include an anonymized screenshot for visible changes.

Please submit only work you can contribute under the [MIT license](LICENSE). Report sensitive issues privately as described in [SECURITY.md](SECURITY.md).
