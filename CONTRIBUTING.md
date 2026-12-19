# Contributing to Agent Inside

Start at the repository root with Node.js 22 (22.19.0 or later) and npm. The workspaces share one lockfile. Use `npm run build` after changing runtime code to refresh the examples.

SDK workspaces compile with TypeScript 7.1.2. The root keeps TypeScript 5.9.3 for tooling that uses the JavaScript compiler API and to check that existing consumers can still use the published declarations. Run the npm scripts to select the intended compiler.

```sh
python3 -m venv .venv
source .venv/bin/activate
python3 -m pip install -r scripts/requirements-docs.txt
npm ci
npm run example
npm run verify
```

The API check uses TypeDoc and Griffe (Python 3.12 or later) to read source
comments. TypeDoc generates the Markdown reference with typedoc-plugin-markdown.
Use `@param`, `@returns` and `@since` on public callables. Griffe reads Python
signatures without importing native code or optional providers. The
TypeScript compiler also walks inferred methods and compares the published
declarations. Keep Python operations aligned with the TypeScript contract.

See [Playground development](#playground-development) for the browser app.
Keep credentials, customer data and paid calls out of tests.

## Check code style

Run these checks from the repository root for the languages you edit.
Keep formatters and linters in development environments only.

| Code | Check | Apply formatting |
| --- | --- | --- |
| JavaScript and TypeScript | `npm run lint` and `npm run format:check` | `npm run format` |
| Python | `ruff check && ruff format --check` | `ruff check --fix && ruff format` |
| Rust | `cargo fmt --manifest-path runtime/Cargo.toml --check` and `cargo clippy --locked --manifest-path runtime/Cargo.toml --all-targets` | `cargo fmt --manifest-path runtime/Cargo.toml` |

`npm ci` installs ESLint and Prettier. Both checks run in `npm run verify`.

Format type tests with the same rules as the SDK. Prefer `expectTypeOf` for
type assertions. When a test needs to prove that a specific call fails to
compile, place `@ts-expect-error` immediately above the invalid expression
and explain the contract. SDK implementation files cannot suppress type
errors. ESLint inline overrides are disabled.

Rust owns the generated TypeScript ABI, prompts and policies. Check them with
`sh runtime/npm.sh --check` and `cargo test --manifest-path runtime/Cargo.toml typescript_policy`.
For the shared runtime job, install `python3 -m pip install ruff==0.17.8 grimp==3.21` in a virtual
environment and use `rustup component add rustfmt clippy` with Rust 1.100.1.
Clippy blocks correctness, suspicious code, performance and redundant closure
findings. Review other warnings when touching the affected code.

### TypeScript and JavaScript functions

- Use function declarations for exports and module-level helpers. Keep an
  explicitly typed arrow when the variable's type supplies the signature.
- Use arrows for inline callbacks. For named local helpers, prefer an arrow
  for an expression body and a declaration for a block body. Line wrapping
  does not affect the choice.
- In object literals, use method shorthand for block bodies. An arrow can
  return an expression directly, as in the example below.

```ts
let stock = 3;
const inventory = {
  available: () => stock > 0,
  reserve() {
    if (stock > 0) stock--;
  },
};
```

Preserve lexical bindings such as `this` and `arguments`, contextual typing
and control-flow narrowing. ESLint checks module-level declarations, inline
callbacks and object methods. Review named local helpers in context.

### Python and Rust functions

- In Python, use `def` or `async def` for named functions. Keep `lambda` for
  inline expressions. Ruff checks lambda assignments (E731) and wrappers
  that only forward arguments (PLW0108).
- In Rust, use `fn` for shared helpers and prefer a local `fn` for a named
  block that needs no captures. Use closures for callbacks, short expressions
  and captured state. Clippy rejects redundant closures around functions and
  methods.

Pass the callable directly when the arguments and behavior match. Preserve
deferred lookup in Python and capture or borrowing semantics in Rust.

## Module boundaries

Put shared contracts in a module named for what callers exchange. Keep private
types and helpers beside the implementation they serve. Import shared types
from their owner so a type-only consumer never needs the execution module.

CI rejects direct and indirect module cycles. Run the check for the code you edit.

| Scope | Command | Dependencies checked |
| --- | --- | --- |
| TypeScript SDK | `npm run lint` | dependency-cruiser follows source imports, including types and workspace exports. It skips specs. |
| Python SDK | `python3 sdk/python/check_imports.py` | Grimp reads static imports including package initializers and type checks. Python's graphlib checks the resulting graph. |
| Rust runtime | `sh runtime/check-imports.sh` | cargo-arc checks both the library and npm Wasm crate roots, including re-exports and test modules. |

Install the Rust checker with `cargo install cargo-arc --version 0.6.2 --locked --debug`.
It combines conditional modules across configurations. Check the reported edges
when features are mutually exclusive. Static checks cannot see dynamic Python
imports or Rust modules generated by macros.

- Keep shared TypeScript contracts in each SDK’s `src/types/`, grouped by purpose. Import from the specific file. Keep private types with the code they describe.
- TypeScript separates [tool declarations](sdk/typescript/core/src/types/tool.ts)
  from handlers. Use [utils](sdk/typescript/core/src/utils/) for helpers shared
  by independent features, with one file per purpose.
- Python re-exports [public data classes](sdk/python/agent_inside/_contracts.py)
  from the package root. Shared encoding and callback helpers live in
  [`_utils.py`](sdk/python/agent_inside/_utils.py).
- Rust keeps [wire types](runtime/src/protocol.rs) separate from turn state.
  Keep behavior intrinsic to a type in its `impl`.

Share a helper only when its callers agree on input, errors and side effects.
For example, provider payloads can contain class instances while stored JSON
must contain plain data.

## Make a change

- Start with the [source map](sdk/typescript/core/src/README.md). Keep application permissions and business rules in host tools.
- Add a failing case that captures the user's observable outcome. For a shared API, exercise both the AI SDK path and the direct Workers path. Cover rejected calls and repeated writes where applicable.
- Check public imports and types in a consumer example. Document every public export and method at its declaration with JSDoc or a Python docstring. List Python exports in `__all__`. Run `npm run api:update` and review the resulting [TypeScript index](docs/typescript/reference.md), [Python index](docs/python/reference.md) and [declarations](test/api/). CI rejects missing descriptions and stale output. Update the [guide](docs/README.md) and runnable examples when behavior changes.
- Run `npm run verify` for types, build, public API tests, internal tests and offline evaluation. Report live measurements separately if available.

## Review every pull request

For both app users and developers, what can they accomplish, and what
must they learn or do? Include the answer in the PR, even for internal
changes. A sentence explaining why both workflows stay the same is enough
when there is no impact.

When either workflow changes, show the same task before and after with
a short reproduction or example. Explain any added work and why a simpler
approach would fall short. Reviewers should check the diff against that
example, including work shifted to app code, configuration or prompts.

List checks run. Flag changes to public types, storage keys, wire formats
or billing behavior explicitly.

## Playground development

Use Node 24. From the repository root run:

```sh
npm ci
cd playground
npm ci
npm test
npm start
```

After `npm run build` in `playground/`, run `node --test views.test.js` with Chrome installed to check view switching offline.

On first use, Python loads Pyodide and the shared Rust WebAssembly runtime
(about 14 MB before compression). A worker runs the SDK from this checkout. To regenerate
the Python bridge after a Rust change, install wasm-bindgen-cli 0.2.105 and
the wasm32-unknown-unknown Rust target, then run `sh python/build.sh`.
The checked-in WASM bridge covers the four demos, not the full native API.

The app consumes the built SDK packages from this checkout. Rebuild them and
repeat `npm ci` in `playground/` after SDK changes. To host the static app, run `npm run build` in `playground/`
and serve `dist/` over HTTPS at a directory URL ending in a slash.

### Local ChatGPT sign-in

After setup, run `npm run chatgpt` in `playground/` and open the printed
127.0.0.1 URL. Select ChatGPT, then Continue with ChatGPT. After authorizing
plan usage, select a model in Chat. Only Send starts inference. In this mode the local server runs the selected SDK. This uses the
[local open-source OAuth flow](https://developers.openai.com/siwc/token-sharing-open-source).
Remote hosting requires a separate OpenAI integration.

This single-user helper listens on IPv4 loopback. It remembers a host ID, issued
client ID and verified account subject in ~/.config/agent-inside-playground/registration.json.
OAuth tokens stay in server memory. The session lasts at most one hour, with no
automatic refresh. Select Mock model to disconnect or stop the local process.
Reloading drops the tab handle. Reauthorize to resume. To switch accounts stop
the server and move the registration file aside. Disconnecting locally does not
revoke the grant in ChatGPT.

## Try the package in another project

Run `npm run preview` after `npm ci`. It checks the packed exports, declaration
files, source maps and examples in fresh projects. Only after they pass does
it print a temporary directory containing the four tested tarballs. Follow
the [installation table](docs/typescript/api.md#choose-your-packages) to select files
for your app. The workspace and npm registry are unchanged.

## Publish a stable release

One tag covers four npm archives, four CPython 3.12+ stable ABI wheels and one
GitHub Release. Core embeds the shared Rust runtime as Wasm. Keep the
Rust crate, native replay bundle and desktop examples internal.

### Before tagging

- Confirm ownership of all four npm packages. Each must trust
  `rdlabo-dev/agent-inside` and `release.yml` for npm trusted publishing.
- Set up the GitHub `pypi` environment with release tag restrictions and
  reviewers. In PyPI, configure a pending trusted publisher for the first
  release of `agent-inside` (owner `rdlabo-dev`, repository `agent-inside`,
  workflow `release.yml`, environment `pypi`). Verify the existing publisher
  on later releases. A missing project page does not guarantee the name is
  available. Resolve naming and ownership before tagging.
- Review the [public API](test/api/) and [Python guide](docs/python/README.md).
  Add a nonempty `## X.Y.Z` section to the [changelog](CHANGELOG.md) in
  a PR. Include upgrade steps for persistent records and identify any
  differences between bindings.
- Run `npm ci`, `npm run verify` and `npm run preview`. Confirm the
  [Rust replay](.github/workflows/turn-probe.yml) and [wheel builds](.github/workflows/wheels.yml)
  pass on the intended changes. Check the replay logs for skipped native
  toolchains. Merge after review and check main CI.

### Publish once

From clean, up-to-date main, run `npm run release -- minor` for a minor
release. Choose `patch` or `major` for the other increments. The command
checks the changelog and remote refs, runs `npm version` to align the four
manifests, Core peer pins, lockfile, Python project and install examples,
then pushes main and the annotated `vX.Y.Z` tag atomically to origin.
This command starts publication.

Release builds pin package documentation links to the tag in disposable
checkouts. Keep repository links on `main` in the source package READMEs.
The release checks validate the packaged links against the tagged files and headings.

Follow the [Release workflow](.github/workflows/release.yml) on the tag.
Check the tested npm archives, all four wheels and shared runtime checks before
approving publication to PyPI. Confirm all four npm `latest` tags and
install the released packages in a fresh project. On Linux x86_64
(manylinux) and macOS arm64, install the exact wheel version from PyPI in
a clean CPython 3.14 environment and run `python -I examples/python/inventory.py`.
Verify that the public GitHub Release targets the same commit, has the
exact tag as its title and includes the changelog section and migration links.

### Recover a partial release

The registries publish independently. If a job stops, preserve the tag
and tested artifacts. Compare npm `dist.integrity` and PyPI file SHA-256
digests against the corresponding archives. Stop on any mismatch or
missing evidence. For a transient failure, rerun failed jobs on the
same workflow run to resume with the missing files. If only release notes
failed, check for an existing GitHub Release before retrying. Never move a
published tag or use the release command again to retry a failed job.
