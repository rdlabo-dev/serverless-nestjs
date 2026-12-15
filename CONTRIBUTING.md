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

Run `npm run preview` after `npm ci`. It checks the packed exports, declaration
files, source maps and examples in fresh projects. Only after they pass does
it print a temporary directory containing the five tested tarballs. Follow
the [installation table](README.md#install-in-another-project) to select files
for your app. The workspace and npm registry are unchanged.

## Prepare a preview release

1. Start from a clean checkout. Review the [public API](test/api/) and write
   notes for users covering changes to dependencies, permissions and stored data.
2. In a release branch, set the candidate versions in the package manifests.
   Pin the Core peer in MCP, OpenTelemetry and NestJS to the candidate Core version. Refresh
   the root lockfile with `npm install --package-lock-only --ignore-scripts`.
3. Run `npm ci`, `npm run verify` and `npm run preview`. Save the tarball
   hashes with the candidate commit. Test those exact files in downstream apps.
4. Keep the root private. All five workspaces are currently private too.
   Publishing requires a separate release decision and a reviewed change to
   the selected packages. Revalidate any repacked files before publication.
   Release Core before packages with a Core peer and use a preview tag.

In a pull request, describe the developer workflow affected, include a
small reproduction and list checks run. Flag changes to public types,
storage keys, wire formats or billing behavior explicitly.
