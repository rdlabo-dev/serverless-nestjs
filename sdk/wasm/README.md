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
checks handwritten modules with Prettier, ESLint and dependency-cruiser.
Run `npm run lint` after `npm ci` to check for import cycles and imports
from TypeScript SDK source modules under `sdk/typescript/*/src/`.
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
access. Copy the generated `sdk/wasm/dist` directory as one unit. Run
the [offline example](example.mjs) from the repository root after the build.

```sh
node sdk/wasm/example.mjs
```

Expect `12 bottles`. Node reads the local binary with `readFile` and passes
its bytes to `initialize`. The example uses a scripted model. Replace the
lookup and model callbacks with your application's functions. A generation
returns `{ calls: [{ name: 'stock', args: { sku: 'red' } }] }` or
`{ text: '12 bottles' }`. A reviewer returns a verdict such as `'accept'`.
Bind the inventory to an authenticated shop and return only model-visible JSON.
Pass `authorize: name => ...` to refresh access. Each run has a separate
Rust turn. The model must never control the catalog or the receipt stream.

Pass plain JSON data for schemas, model replies and read results. The agent
rejects non-finite numbers, undefined values, sparse arrays, cycles and
objects such as Maps and Dates. An explicit `null` stays distinct from a
missing field. Project application objects to public JSON in the handler.

On an argument correction, use `generate.rejectedArguments` to identify the
previous mistake. Derive the replacement from the question or other trusted
facts. The rejected value is neither a read result nor a user instruction.

## Check two shops with SQLite

After building, run `node sdk/wasm/inventory.mjs`. The [offline app](inventory.mjs)
uses Node's experimental SQLite module in memory. Both shops sell the same
SKU. The app binds the shop in the session and sends only its count to the
model. A sale in the app changes the next answer from 12 to 11 bottles.
Revoking membership during review stops the third lookup before SQL runs.
The check also fails if either shop name or the other count reaches the model.

## API coverage

| Task | Standalone Wasm | Scope |
| --- | --- | --- |
| Define a lookup | JSON Schema and execute callback | Closed inputs, read tools only |
| Generate, review, execute | `new Agent({ model, tools }).run(question)` | Async text result |
| Native turn | `Turn.open(steps, catalogJSON)`, `step(receiptJSON)`, `close()` | Shared receipt protocol, call close in finally |
| Versioned actions | Raw turn only | Host must authenticate approval, claim atomically, enforce version and reconcile |

When porting a [TypeScript read](../../docs/typescript/tools.md) or a
[Python function](../../docs/python/tools.md), translate its input schema
or annotations into `parameters`. Bind the authenticated session in the
handler and use `authorize` in place of `enabled`. Return only public fields
from the handler. Wasm has no separate output projection or pagination hook.

`run` resolves to text. TypeScript and Python return a result with text,
usage and a finish reason. Use those SDKs for threads, structured responses,
proposals, approval workflows, streaming or MCP. After preparing the existing
[turn comparison](../../eval/turn/build.sh), run
`sh sdk/wasm/check.sh "$PWD/runtime"` for the cross-binding replay.

Both APIs release their native handle through `Turn.close()`. Use
`Turn.open(undefined, catalogJSON)` to inherit the runtime step limit.
The agent uses the same default unless you specify
`maxSteps`. The [scripted reads](../../test/fixtures/tool-contract/agent-reads.v1.json)
exercise every review verdict, SKU-specific evidence and revoked access
through `Agent.run`. Only the generation instructions, tool and reply
constraints, review proposal, rubric and projected evidence go to the model.
