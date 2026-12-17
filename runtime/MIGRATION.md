# Unify turn execution and its tests

Reviewed plan for the published TypeScript paths. Follow [the ownership rules](BOUNDARIES.md).
The target is one Rust decision for each portable rule and one authoritative
suite for that rule. Keep public entry points, tool callbacks and event types stable.

## Implementation order

1. **Protect the reference.** Run the existing 14 scenarios on both public paths
   before changing either. For migration comparisons, build the pre-change revision
   in a separate checkout and retain its traces as temporary test inputs. Compare
   offered tools, reviews, actual calls and order, evidence, approvals, outcome,
   usage and event order. Capture events separately where baseline.mjs omits them.
   Reproduce differences with failing integration tests before changing behavior.
2. **Prove packaging first.** Build the Rust binding in the producer workflow.
   Test the packed npm artifact in Node ESM, Workers and the NestJS example,
   including a Core-only install. Verify module loading with the real bundler,
   startup cost and package size. Keep the existing synchronous API and avoid
   consumer build tools or runtime downloads. Exercise rollback to the prior
   package. Stop the cutover if any target cannot load the artifact.
3. **Move dispatch together for both paths.** Feed validated, transformed
   arguments and offered tool identities into the existing Rust Turn. Keep
   original call IDs and native values in the host. Verify equivalent signatures
   for reordered keys, transformed values and non-JSON host types before dispatch.
   Rust owns batch eligibility, completed reads, review order and rejection.
   Preserve partial failures, journal replay and corrections. Remove matching
   checks in managed-tools.ts, structured-tools.ts, loop/turn.ts and progress.ts
   in the same change as the switch. Keep JS scheduling and buffer ownership.
4. **Move remaining transitions.** Cover repair scope, model promotion, limits,
   steering, approval, stopping and write recovery through the same Turn.
   Verify the host rechecks permission and consumes approval at commit. Exercise
   cancellation before and after commit, unknown outcomes and failed saves.
   Remove replaced state and branches as each consumer migrates. Never run a
   comparison against a real tool twice. Replay recorded receipts offline.
5. **Verify and retire migration fixtures.** Run npm run verify, npm run preview,
   the NestJS build and Lambda tests, sh runtime/turn/build.sh and
   sh runtime/turn/native/check.sh. Compare offline journeys with the reference.
   Report live quality, latency and cost separately when opted in. Remove
   temporary comparisons once all consumers pass. Keep independent contract
   expectations and a tested package rollback, with no second production loop.

## Test ownership and removal criteria

| Behavior | Authoritative test | Binding coverage to keep |
| --- | --- | --- |
| Duplicate pair, mixed batch, read limit | Extend existing cases in src/tests.rs | Verify limit forwarding and actual callback count. Avoid repeating the Rust matrix in test_agent.py and workers.test.mjs. |
| Completed read, correction, retry | Add the missing completed_read assertion in Rust using the existing Count red once scenario or extend an existing Rust test | Keep transformed arguments, journal restoration and public event mapping. Reduce rejection.test.mjs permutations once parity is proven. |
| Review scope, promotion, stopping | Rust transition tests | Retire corresponding generation.spec.ts assertions with progress.ts. Keep provider errors and AbortSignal behavior. |
| Write recovery | Rust journal transitions | Keep real host storage, permission changes, cancellation and exactly-once effects. |
| Provider and tool formats | Host adapter tests | Verify what our adapter sends and executes. Do not retest AI SDK, Zod, Python reflection or serde internals. |

For every deletion, identify the Rust assertion for the same failure mode and
verify it detects a broken decision. Preserve distinct host failures. Use one
shared fixture for cross-language transport checks. Avoid multiplying policy
cases by provider. Keep grading tests for the evaluator's own decisions.

## Review findings incorporated

- **Reference independence.** compare.mjs imports baseline.mjs, which loads the
  current package. Once both paths use Rust, equality alone can hide a shared
  regression. Use the pre-change reference in step 1.
- **Compatibility.** rejection.test.mjs demonstrates two differences. Map Rust
  duplicate_call to multiple_calls and completed_read to invalid_arguments at
  the public TS event boundary. Keep the original Rust diagnostics internally.
- **Recovery.** Restored evidence restricts retries while allowing journal
  replay. Seeding the completed set with every restored read would prevent that
  replay. Test these states separately.
- **Build and deployment.** The current npm build is tsc only. The probe builds
  Wasm separately. Never remove the working TS path based solely on probe tests.
- **Test gaps.** The Python serial retry test is the only successful explicit
  max_parallel_reads=1 case in test_agent.py. Preserve that wiring check.
  Rust already checks a raised limit and duplicate pairs. Its tests currently
  lack a direct assertion for the completed_read rejection reason.
