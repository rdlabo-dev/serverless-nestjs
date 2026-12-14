# Contributing to Agent Inside

Start at the repository root with Node.js 22 (22.19.0 or later) and npm. The workspaces share one lockfile. Use `npm run build` after changing runtime code to refresh the examples.

```sh
npm ci
npm run example
npm run verify
```

Use `npm run playground` to try the stock tool locally and `npm run demo`
to inspect a rejected call. Both use scripted providers by default.
Keep credentials, customer data and paid calls out of tests.

## Make a change

- Start with the [source map](packages/core/src/README.md). Keep application permissions and business rules in host tools.
- Add a failing case that captures the user's observable outcome. For a shared API, exercise both the AI SDK path and the direct Workers path. Cover rejected calls and repeated writes where applicable.
- Check public imports and types in a consumer example. Run `npm run api:update` and review the resulting [declarations](test/api/) for intentional API changes. Update the [guide](docs/README.md) and runnable examples when behavior changes.
- Run `npm run verify` for types, build, public API tests, internal tests and offline evaluation. Report live measurements separately if available.

## Try the package in another project

Run `npm pack --workspace @agent-inside/core` from the repository root. In a scratch ESM project, install the
resulting tarball by path alongside `ai@6` and `zod@4` for the root API.
Use the [provider guide](docs/providers/README.md) for additional peer dependencies.
The preview has no public release step.

In a pull request, describe the developer workflow affected, include a
small reproduction and list checks run. Flag changes to public types,
storage keys, wire formats or billing behavior explicitly.
