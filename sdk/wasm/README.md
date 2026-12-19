# Standalone WebAssembly (Experimental)

Run a typed lookup with the shared Rust runtime in a JavaScript host.
No npm package, framework, server or TypeScript compiler is needed.
This target ships a WebAssembly binary **and** the matching wasm-bindgen
ES modules. It is not a WASI executable. Your host provides the model,
review, permissions, persistence and actual tool calls.

## Build and try

The experimental target is Node.js 22.23.3 with ES modules, Rust 1.100.1
and wasm-bindgen 0.2.105. Browser hosts are outside the tested scope.
The PR check builds and runs this combination. The repository Verify job
checks the handwritten modules with Prettier and ESLint (zero warnings).
To repeat the style checks after `npm ci`, run
`npx prettier --check 'sdk/wasm/*.mjs'` and
`npx eslint 'sdk/wasm/*.mjs' --max-warnings 0`. Generated code stays in
`dist` and is excluded from both checks.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.105 --locked --bin wasm-bindgen
sh sdk/wasm/check.sh
sh sdk/wasm/build.sh
```

The test checks a stock lookup at 12 bottles, changes the quantity to 11,
then checks the next lookup. It also checks malformed inputs and revoked
access. Copy the generated `sdk/wasm/dist` directory as one unit. Serve
the Wasm as `application/wasm` in browsers.

```js
import { initialize, Agent } from './dist/agent.mjs';

await initialize();
const agent = new Agent({
  tools: {
    stock: {
      parameters: {
        type: 'object',
        properties: { sku: { type: 'string' } },
        required: ['sku'],
        additionalProperties: false,
      },
      execute: ({ sku }) => inventory.getQuantity(sku),
    },
  },
  model: async ({ question, generate, review, rubric, evidence, tools }) =>
    review
      ? judge({ question, review, rubric, evidence, tools })
      : propose({ question, generate, evidence, tools }),
});
console.log(await agent.run('How many red bottles remain?'));
```

Supply your own inventory, proposal and review functions. A generation
returns `{ calls: [{ name: 'stock', args: { sku: 'red' } }] }` or
`{ text: '12' }`. A reviewer returns a verdict such as `'accept'`.
The [offline example](test.mjs) loads bytes from disk in Node. Bind the
inventory to an authenticated shop and return only model-visible JSON.
Pass `authorize: name => ...` to refresh access. Each run has a separate
Rust turn. The model must never control the catalog or the receipt stream.

## API coverage

| Task | Standalone Wasm | Scope |
| --- | --- | --- |
| Define a lookup | JSON Schema and execute callback | Closed inputs, read tools only |
| Generate, review, execute | `new Agent({ model, tools }).run(question)` | Async text result |
| Native turn | `Turn.open(steps, catalogJSON)`, `step(receiptJSON)`, `close()` | Shared receipt protocol, call close in finally |
| Versioned actions | Raw turn only | Host must authenticate approval, claim atomically, enforce version and reconcile |

The high-level API does not implement the TypeScript or Python thread,
streaming, usage reporting or MCP APIs. After preparing the existing
[turn comparison](../../eval/turn/build.sh), run
`sh sdk/wasm/check.sh "$PWD/runtime"` for the cross-binding replay.
