# @xaozz/nexora-agents

Parse agent configuration with Zod. Use safeParse to collect validation errors. The host application supplies model execution, scheduling and tool authorization.

## Install from GitHub

~~~sh
npm install https://github.com/Ninjazum/NEXORA/releases/download/v1.0.0/nexora-agents-0.1.0.tgz
~~~

## Example

Use Node.js 22.13+ and ES modules. From a separate project, install the local folder with `npm install /path/to/NEXORA/packages/agents` after installing the repository dependencies.

```js
import { AgentConfig } from "@xaozz/nexora-agents";

const result = AgentConfig.parse({name:"Reader", objective:"Summarize the report"});
console.log(result);
```

MIT · See LICENSE.
