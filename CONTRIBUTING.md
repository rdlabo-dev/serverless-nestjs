# Contributing to Agent Inside

Start at the repository root with Node.js 22 (22.19.0 or later) and npm. The workspaces share one lockfile. Use `npm run build` after changing runtime code to refresh the examples.

SDK workspaces compile with TypeScript 7.1.2. The root keeps TypeScript 5.9.3 for tooling that uses the JavaScript compiler API and to check that existing consumers can still use the published declarations. Run the npm scripts to select the intended compiler.

```sh
npm ci
npm run example
npm run verify
```

Use `npm run playground` to try the stock tool locally and `npm run demo`
to inspect a rejected call. Both use scripted providers by default.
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
For the shared runtime job, install `python3 -m pip install ruff==0.17.8` in a virtual
environment and use `rustup component add rustfmt clippy` with Rust 1.100.1.
Clippy blocks correctness, suspicious code and performance findings. Review other warnings
when touching the affected code.

## Make a change

- Start with the [source map](sdk/typescript/core/src/README.md). Keep application permissions and business rules in host tools.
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
