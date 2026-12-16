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

## Try the package in another project

Run `npm run preview` after `npm ci`. It checks the packed exports, declaration
files, source maps and examples in fresh projects. Only after they pass does
it print a temporary directory containing the five tested tarballs. Follow
the [installation table](docs/install.md) to select files
for your app. The workspace and npm registry are unchanged.

## Publish a stable release

1. Review the [public API](test/api/) and add a `## X.Y.Z` section to the
   [changelog](CHANGELOG.md) in a PR. Run `npm ci`, `npm run verify` and
   `npm run preview`. Merge after review and check main CI.
2. From a clean, up-to-date main checkout run `npm run release -- patch`.
   Choose `patch`, `minor` or `major` to match the changelog. Pass the increment
   instead of a literal version with the pinned `np` CLI. The root is private. `np` runs the npm version
   hook to align all five manifests, Core peer pins and the lockfile in
   one commit, then pushes that commit and its `vX.Y.Z` tag.
3. Follow the Release workflow on GitHub. The tag starts verification,
   publication of the tested archives and GitHub Release creation. All five
   packages must trust this repository and `release.yml` for npm publishing.
   Only the publish job can request an ID token. No npm token is needed.
4. If publication stops, rerun the failed job on the same commit. It skips an
   existing version only if its registry integrity matches the tested archive.
   Investigate mismatches before publishing a new version.
5. Confirm all five npm latest tags, test a fresh install and check the public
   release notes and tag on GitHub.
