# @xaozz/nexora-automations

Check a graph of up to 30 steps for invalid references, unreachable nodes, cycles and missing approval paths. Check result.ok before using result.definition. Execution and network controls belong to the host.

## Install

~~~sh
npm install @xaozz/nexora-automations
~~~

For the TypeScript declarations in version 0.2.0, use the [release archive](https://github.com/Ninjazum/NEXORA/releases/download/v1.1.0/nexora-automations-0.2.0.tgz). The same 0.2.0 package is also on npm.

## Example

Use Node.js 22.13+ and ES modules. From a separate project, install the local folder with `npm install /path/to/NEXORA/packages/automations` after installing the repository dependencies.

```js
import { validateDefinition } from "@xaozz/nexora-automations";

const result = validateDefinition({
  trigger:{type:"manual"},
  steps:[{id:"check", type:"approval", config:{title:"Review report"}}]
});
console.log(result);
```

MIT · See LICENSE.
