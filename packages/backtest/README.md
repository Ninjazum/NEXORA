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

MIT · See LICENSE.
