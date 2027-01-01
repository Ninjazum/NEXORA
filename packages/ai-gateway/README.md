# @xaozz/nexora-ai-gateway

Returns an ordered list of provider names. Supply configured callbacks and a budgetLeft callback for paid routing. Set geminiTier explicitly to free or paid for Gemini. HTTP clients, API keys and actual requests remain in the host.

## Install

~~~sh
npm install @xaozz/nexora-ai-gateway
~~~

For the TypeScript declarations in version 0.2.0, use the [release archive](https://github.com/Ninjazum/NEXORA/releases/download/v1.1.0/nexora-ai-gateway-0.2.0.tgz). The same 0.2.0 package is also on npm.

## Example

Use Node.js 22.13+ and ES modules. From a separate project, install the local folder with `npm install /path/to/NEXORA/packages/ai-gateway` after installing the repository dependencies.

```js
import { selectProviders } from "@xaozz/nexora-ai-gateway";

const result = selectProviders(
  {mode:"auto", privacy:"strict-offline", ollamaUrl:"http://localhost:11434"},
  {configured:{ollama:()=>true}}
);
console.log(result);
```

MIT · See LICENSE.
