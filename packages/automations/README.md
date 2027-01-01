# @xaozz/nexora-automations

Check a graph of up to 30 steps for invalid references, unreachable nodes, cycles and missing approval paths. Check result.ok before using result.definition. Execution and network controls belong to the host.

## Install from GitHub

~~~sh
npm install https://github.com/Ninjazum/NEXORA/releases/download/v1.0.0/nexora-automations-0.1.0.tgz
~~~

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
