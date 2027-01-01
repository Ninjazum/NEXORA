# @xaozz/nexora-risk-engine

For simulation only. Pass finite positive prices, a positive risk amount and optional rates keyed by currency pair. Verify contract sizes and lot increments separately. No orders are sent.

## Install

~~~sh
npm install @xaozz/nexora-risk-engine
~~~

For the TypeScript declarations in version 0.2.0, use the [release archive](https://github.com/Ninjazum/NEXORA/releases/download/v1.1.0/nexora-risk-engine-0.2.0.tgz). The same 0.2.0 package is also on npm.

## Example

Use Node.js 22.13+ and ES modules. From a separate project, install the local folder with `npm install /path/to/NEXORA/packages/risk-engine` after installing the repository dependencies.

```js
import { positionSize } from "@xaozz/nexora-risk-engine";

const result = positionSize({
  symbol:"EURUSD", entry:1.10, stopLoss:1.09,
  riskAmount:100, accountCurrency:"USD"
});
console.log(result);
```

MIT · See LICENSE.
