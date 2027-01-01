# @xaozz/nexora-agents

Parse agent configuration with Zod. Use safeParse to collect validation errors. The host application supplies model execution, scheduling and tool authorization.

## Install

~~~sh
npm install @xaozz/nexora-agents
~~~

For the TypeScript declarations in version 0.2.0, use the [release archive](https://github.com/Ninjazum/NEXORA/releases/download/v1.1.0/nexora-agents-0.2.0.tgz). The same 0.2.0 package is also on npm.

## Example

Use Node.js 22.13+ and ES modules. From a separate project, install the local folder with `npm install /path/to/NEXORA/packages/agents` after installing the repository dependencies.

```js
import { AgentConfig } from "@xaozz/nexora-agents";

const result = AgentConfig.parse({name:"Reader", objective:"Summarize the report"});
console.log(result);
```

MIT · See LICENSE.
