# @xaozz/nexora-backtest

Supply chronological candles with timestamps in milliseconds. Returns a parsed strategy, closed trades, an equity curve and summary statistics. Use at least 200 bars for the trend templates. Synthetic simulations cannot establish future performance.

## Install

~~~sh
npm install @xaozz/nexora-backtest
~~~

For the TypeScript declarations in version 0.2.0, use the [release archive](https://github.com/Ninjazum/NEXORA/releases/download/v1.1.0/nexora-backtest-0.2.0.tgz). The same 0.2.0 package is also on npm.

## Example

Use Node.js 22.13+ and ES modules. From a separate project, install the local folder with `npm install /path/to/NEXORA/packages/backtest` after installing the repository dependencies.

```js
import { backtestCandles, TEMPLATES } from "@xaozz/nexora-backtest";

const bars = Array.from({length: 500}, (_, i) => {
  const c = 100 + Math.sin(i / 10) * 5;
  return {t: 1704067200000 + i * 3600000, o:c, h:c+1, l:c-1, c, v:1};
});
const result = backtestCandles(bars, TEMPLATES[1], {tf:"1h"});
console.log(result);
```

## Real costs and many variants

By default every trade pays a flat `strategy.costR`. Pass `costs` to charge the price instead, in basis points (0.01 %). A tight stop then costs more R than a wide one. The dearer of the two is used. `stats.avgCostR` shows the result.

```js
const data = prepareCandles(bars); // reuses indicators between runs; do not change the bars afterwards
for (const slAtr of [1.5, 2, 3]) {
  const {stats} = backtestCandles(data, {...TEMPLATES[0], slAtr}, {tf:"1h", costs:{perSideBps:7, carryBpsPerDay:3}});
  console.log(slAtr, stats.expectancyR, stats.avgCostR, stats.openDrawdownPct);
}
```

`prepareCandles`, `costs`, `end`, `avgCostR` and `openDrawdownPct` are in source version 0.3.0, which is not on npm yet.

MIT · See LICENSE.
