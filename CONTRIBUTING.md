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

## Publish a stable release

1. Update all five package versions on a release branch. Pin the Core peer in
   MCP, OpenTelemetry and NestJS to the same version. Keep the root private.
   Refresh the lockfile with `npm install --package-lock-only --ignore-scripts`.
2. Review [API changes](test/api/) and update the [changelog](CHANGELOG.md).
   Run `npm ci`, `npm run verify` and `npm run preview`. Merge the reviewed
   change and check both verification jobs on the resulting main commit.
3. From a clean checkout of that main commit run `npm run release -- X.Y.Z`
   with the approved version. This requires GitHub CLI authentication.
   Follow the printed workflow link. The release workflow verifies the commit,
   tests the archives, publishes all five via npm Trusted Publishing, then
   creates the GitHub release and tag from the matching changelog section.
   Each package must trust this repository and `release.yml`. Only the
   publish job can request an ID token. No npm token is needed.
4. If publication stops, rerun the failed job on the same commit. It skips an
   existing version only if its registry integrity matches the tested archive.
   Investigate mismatches before publishing a new version.
5. Confirm all five npm latest tags, test a fresh install and check the public
   release notes and tag on GitHub.

In a pull request, describe the developer workflow affected, include a
small reproduction and list checks run. Flag changes to public types,
storage keys, wire formats or billing behavior explicitly.
