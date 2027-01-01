# @nexora/ai-gateway

Returns an ordered list of provider names. Supply configured callbacks and a budgetLeft callback for paid routing. Set geminiTier explicitly to free or paid for Gemini. HTTP clients, API keys and actual requests remain in the host.

## Example

Use Node.js 22.13+ and ES modules. From a separate project, install the local folder with `npm install /path/to/NEXORA/packages/ai-gateway` after installing the repository dependencies.

```js
import { selectProviders } from "@nexora/ai-gateway";

const result = selectProviders(
  {mode:"auto", privacy:"strict-offline", ollamaUrl:"http://localhost:11434"},
  {configured:{ollama:()=>true}}
);
console.log(result);
```

MIT · See LICENSE.
