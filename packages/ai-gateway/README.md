# @xaozz/nexora-ai-gateway

Returns an ordered list of provider names. Supply configured callbacks and a budgetLeft callback for paid routing. Set geminiTier explicitly to free or paid for Gemini. HTTP clients, API keys and actual requests remain in the host.

## Install from GitHub

~~~sh
npm install https://github.com/Ninjazum/NEXORA/releases/download/v1.0.0/nexora-ai-gateway-0.1.0.tgz
~~~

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
