# @xaozz/nexora-risk-engine

For simulation only. Pass finite positive prices, a positive risk amount and optional rates keyed by currency pair. Verify contract sizes and lot increments separately. No orders are sent.

## Install from GitHub

~~~sh
npm install https://github.com/Ninjazum/NEXORA/releases/download/v1.0.0/nexora-risk-engine-0.1.0.tgz
~~~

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
