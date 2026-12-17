# Moving a turn decision into Rust

Both published TypeScript paths already use the [Rust driver](src/driver.rs).
Use this checklist when moving a remaining rule or retiring a duplicate test.
Start with the [ownership table and remaining work](BOUNDARIES.md#remaining-migration-work-for-the-next-release).

## Preserve a reference

1. Identify the decision, its inputs and every consumer. Record one user journey
   with the expected outcome and forbidden effects. Reproduce any observed
   failure before changing the implementation.
2. Check the [frozen TypeScript reference](../eval/turn/reference.mjs).
   The [comparison](../eval/turn/compare.mjs) checks its trace hash. Two
   bindings can agree on a shared regression, so keep independent expectations.
   For behavior outside the reference, capture the pre-change trace in a
   separate checkout. Compare calls, arguments, evidence, approvals, event
   order and usage as appropriate. Replay receipts offline. Never repeat a
   real write to obtain a comparison.
3. Supply validated facts to Rust and remove the superseded decision from
   each migrated binding. Keep native transformations and I/O in the host.
   Check permissions and consume approval atomically at commit.

## Decide which tests to keep

Before removing a case, name the Rust assertion covering the same failure
and verify it fails when the decision is broken. Keep a binding test whenever
the failure could still occur while Rust returns the correct decision.

| Decision covered in Rust | Observable behavior to keep in the binding |
| --- | --- |
| Duplicate calls and read limits | Transformed arguments, forwarded limits and actual callback counts |
| Completed reads and corrections | Restored evidence, journal replay and public rejection events |
| Review, promotion and stopping | Provider requests, cancellation and event delivery |
| Approval and recovery | Permission changes, atomic claims and a single business effect after a lost response |

For example, `completed_reads_reject_the_entire_batch_until_steering` in
[the Rust suite](src/tests.rs) checks the `completed_read` rejection.
A host test that restores a journal still matters. Treating every restored
read as already dispatched can prevent the intended replay.

## Verify the change

Follow the [runtime setup](README.md#reproduce) and run these checks from
the repository root.

```sh
npm ci
npm run verify
node --test eval/journeys/*.test.mjs
sh runtime/npm.sh --check
sh eval/turn/build.sh
sh test/native/check.sh
python3 eval/turn/bundle.py
```

For packaging changes, also check the [installed packages](../CONTRIBUTING.md)
and [NestJS Lambda example](../.github/workflows/verify.yml). Verify that the
previous package can still be restored. Remove temporary comparisons after
all consumers pass. Keep live quality, latency and cost measurements separate
from scripted replay.
