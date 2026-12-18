# Shared Rust turn runtime

When a guest confirms a change, the TypeScript and Python SDKs need to
agree on which operation was approved. Shared decisions live here.

The [Rust core](src/lib.rs) owns portable turn decisions. It selects the
next step, checks proposed calls, projects evidence, handles approval and
recovery, and accounts for usage. Bindings supply native types and I/O.
See [who owns each decision](BOUNDARIES.md) and the [migration checklist](MIGRATION.md)
before moving a rule or removing a binding test.

[Install the Python binding without Node.js](../docs/python/README.md) to use
typed tools with your own provider.

## Next release migration

The [Workers](../eval/turn/direct.mjs) and [Python](../sdk/python/agent_inside/__init__.py)
bindings exchange typed receipts with Rust. Both npm paths use the
[command driver](src/driver.rs) with the same [engine](src/engine.rs).
Each turn has its own Wasm instance. JS retains callback receivers, provider
IDs, native values and cancellation signals. Page projections use local
signature IDs. The browser history entry stays independent of Wasm.

Synchronous calculations share a separate instance. The binding passes
counts, decimal prices, balances and machine-readable provider signals.
Rust applies the same cache pricing, budget and retry rules as the native
binding. Keep monetary values as decimal strings through settlement.
Never pass credentials, provider messages or account identifiers to the
calculation buffer.

Run `sh runtime/npm.sh` from the repository root with Rust 1.100.1,
rustfmt and the wasm32-unknown-unknown target. Commit the generated ABI
and Wasm together. The producer build uses the locked Cargo dependencies
for exact decimal arithmetic. The npm compiler wrapper normalizes crate
metadata and registry paths so macOS and Linux produce identical bytes.
The same command with `--check` runs the Rust driver tests and checks both
files. The ordinary npm build embeds the module for
Node and browsers. Workers use the workerd export condition and a Wasm
module loader. Consumers need no Rust installation or runtime downloads.

The [Rust export test](src/policy.rs) checks the TypeScript prompt catalog,
provider error vocabulary and standalone write rules. Regenerate them here with
`UPDATE_TURN_POLICY=1 cargo test --locked typescript_policy`.

Test portable behavior in Rust. Keep integration tests for native values and
observable effects such as callback order, cancellation, persisted claims and
the public rejection names. Avoid repeating policy matrices in each binding.

## Verification only

[Scripted comparisons](../eval/turn/compare.mjs), [Workers evaluation](../eval/turn/workers.mjs),
[native replays](../test/native/check.sh) and the [local bundle](../eval/turn/BUNDLE.md) test
the migration. They run offline by default. Swift and Kotlin exercise
desktop bindings. Internal artifacts retain their `probe` names for
compatibility with existing build and replay tools.

## Reproduce

After `npm ci` at the root, the reference check only needs Node:

```sh
node eval/turn/baseline.mjs
```

For the comparison use Linux, Node 22.23.3 or newer, Python 3.14 with venv,
and stable Rust with rustfmt. Install the build tools in a disposable environment.

```sh
rustup target add wasm32-unknown-unknown
cargo install wasm-bindgen-cli --version 0.2.105 --locked
python3 -m pip install maturin==1.16.0
sh eval/turn/build.sh
```

Cargo embeds the [shared prompt catalog](src/prompts.json)
directly. Building the wheel or Wasm
binary requires neither Node nor compiled Core. Rust selects the review
criteria and keeps a question or blocker mandatory on retry. Hosts with
free-text responses use the general answer rubric.

The script checks Rust and TypeScript, compiles Wasm, builds a wheel, installs
it offline into a separate virtual environment, and runs the comparison.
Use a separate Cargo target directory for each checkout. Neither the wheel nor the Wasm module is published in npm.

## Replay native Rust, Swift and Kotlin

Run `sh test/native/check.sh` after the runtime build.
The harness replays the same receipts through native Rust and compares
every JSON response with Wasm. It also exercises the private [C ABI](../test/native/turn.h)
from Swift when `swiftc` is installed, and Kotlin/JVM over JNI when both
`kotlinc` and a JDK are installed. Set `KOTLINC` to the compiler script
path if needed. The script reports absent compilers as skipped. No mobile
SDK, simulator or device is involved.

The C ABI uses one opaque handle per turn. Send UTF-8 bytes with their
lengths and copy the returned JSON before the next call. Serialize access
and release each handle once. The harness tests non-BMP text and an escaped
NUL as well as the scripted turns. All decisions run in Rust. The hosts
move receipts and replies only. The native build disables the default
Python feature and needs no Python library. These desktop probes do not
cover mobile packaging, UI, lifecycle or device-specific behavior.

## Inspect a local bundle

After both build scripts, run `python3 eval/turn/bundle.py` with
Python 3.14 on Linux or macOS. Use a clean checkout with one wheel in
`eval/turn/dist/python`. The command packages a private host-specific archive in
`eval/turn/dist` with a separate SHA-256 manifest. It checks every
extracted file, checks the Rust source offline, runs the installed wheel example
and starts native and Wasm turns outside the checkout. [The included guide](../eval/turn/BUNDLE.md) explains the supported entry points.
CI verifies the bundle locally and publishes nothing.

## Compare Core and Rust on Workers

After the build, run `node eval/turn/workers.mjs` locally. The default
runs [12 synthetic tasks](../eval/cases.mjs) on each engine, checks the
generation inputs, tool declarations and review requests against each other,
and grades actual read calls, answer content and the terminal tool (answer or clarification). The default serial script returns each
read separately. A separate test rejects the second of two simultaneous reads
and checks that neither runs. Offline timings include local mocks only.

For an **opt-in paid comparison**, supply the same trusted local QA module as
[the review evaluation](../eval/README.md#compare-answer-review-inputs-on-cloudflare).
Its `connect()` returns a Workers AI session with `run` and `close`. Authenticate
and enforce spending limits in that module. A session may implement
`startTurn({ id, engine, maxParallelReads })` to label its local usage ledger.
The runner awaits this hook once before each turn and never sends the labels
to the model. For a TypeScript module, use Node.js
22.19+ with type stripping enabled. From the repo root:

```sh
node eval/turn/workers.mjs --live "$QA_MODULE" "$GATEWAY" "$MODEL" > serial.json
node eval/turn/workers.mjs --parallel --live "$QA_MODULE" "$GATEWAY" "$MODEL" > parallel.json
```

Use a bare OpenAI model ID without the provider prefix. Each command runs 24
turns, alternating the engine order. Each turn allows five generations,
12,000 reported tokens and a 60-second deadline. A generation may propose
one call by default or two with `--parallel`. Reviews remain individual.
Run `node eval/turn/workers.mjs --parallel` without credentials to
replay the two N005 reads in one generation. The serial run proposes them
in separate generations. Both check the actual requests against Core.
Scripted latency and usage do not predict live performance.
The fixed model and local routing decision remove classifier calls. Both
engines use the same Workers transport, Jev reviewer and read-only tools.

Compare success, extra calls, unsupported answers, day offsets, verdicts,
p95 and cost together. With 12 tasks p95 is the maximum. Unknown usage or
price stays null. Use the QA ledger when the gateway omits prices. A thrown
binding error stops the run and discards its report. Never interpret an
incomplete run as a quality measurement.

The [Workers adapter](../eval/turn/direct.mjs) passes registered read schemas to Rust.
The portable subset covers closed nested objects with required and optional
keys, arrays, null, nullable types, scalar enums, strings, booleans and safe
integers. Rust also checks integral bounds, item counts and string lengths
in Unicode code points. Host validators still own formats and transforms. Their
public JSON result must fit the portable shape. Each native validator runs
once and the same normalized call reaches review and execution. Invalid or duplicate proposals consume a generation and discard the
whole batch before review or execution. Rust can request a new proposal
within the remaining limits. The comparison records each rejection.
On context overflow, generation keeps reduced read results for the rest of
the turn while review retains the original evidence. Writes, multi-turn
dialogue and streaming have separate offline checks.

## Assess a saved Workers comparison

After the build, run `node eval/turn/assessment.mjs serial.json`
or pass `parallel.json` separately. This command uses only the local report
and a fresh scripted replay at the same read limit. It makes no provider
requests. Keep the report with the revision that produced it.

Both engines must have exactly one row for each synthetic task. The evaluator
checks terminal messages and actual calls against the fixtures, recomputes
totals and p95, and counts the cost of unsuccessful attempts. Rust must have
at least as many successes as Core. Cost per success may increase by at most
10% and p95 by at most 20%. Fixed decisions must match. Wrong or unsupported
answers, extra or repeated calls and dispatches without a matching approved
proposal or outside the fixture catalog fail the comparison. Completed turns
must execute every approved read in dispatch order. Catalog checks
here cover synthetic reads only. They cannot verify real user permissions.

`comparison` stays on hold for incomplete or unpriced runs, zero successes
on either engine or scripted measurements. Timeouts, cancellations and transport
errors leave a run incomplete. Only `exhausted`, `max_steps` and `budget_exceeded`
count as measured failures. A clean scripted replay reports
zero `fixedDifferences`. A passing provider comparison still covers only
the synthetic tasks. `migration` remains on hold pending separate application
tests for actual permissions, writes, recovery and field performance.

## Use the installed Python wheel

For a Python-only install, follow the [Python installation and provider guide](../docs/python/README.md).
If you ran the full comparison build, use its installed wheel with
`eval/turn/.venv/bin/python -I examples/python/inventory.py` from the
repository root. The [SQLite example](../examples/python/inventory.py) uses a scripted provider
and queries a local database for the actual counts.

The Python wheel supports synchronous and async functions. Use keyword
arguments typed with `str`, `bool`, safe `int`, homogeneous `Literal`, `list[T]`,
or nonrecursive `TypedDict` with optional `NotRequired` keys. A parameter
annotated `T | None` accepts null but remains required unless its default
is `None`. Type hints and docstrings supply the provider schema. Rust checks
the entire batch against the same shape before review. Invalid JSON argument
shapes consume a generation and can be corrected. A batch mixing reads and writes is rejected as a whole and can be
corrected within the same step budget. Nonportable native values and
unavailable tools still raise errors.
Python and Workers default to one read per step. Set `max_parallel_reads=2`
in Python or `maxParallelReads: 2` in Workers to allow pairs. Rust enforces
the limit even when a provider returns a larger batch. Each rejected
batch consumes a generation without review or dispatch.
This covers the closed objects in the probe. Standard Schema transforms and
custom validation stay in the host. Read results must be JSON
values. Use async functions for nontrivial I/O as sync functions run inline.

- `provider.generate(question, *, tools, history, tier, system)` returns a
  `{"text":"..."}` or `{"calls":[{"name":"stock","args":{"sku":"red"}}]}`
  proposal. Each run has its own history of proposals, verdicts and results.
  The host maps `tier` to a model ID. Rust selects `routine`, `reasoning` or
  `advanced` on each attempt and stays at the highest eligible tier once reached.
- For a follow-up, pass completed text pairs oldest first, e.g.
  `run("今は何本？", prior=[("赤の在庫は？", "12本です")])`. The host loads
  only dialogue the caller can still access. Rust reserves the question and
  retains the newest whole pairs in Core's 16,384-byte packed text envelope.
  If the question alone exceeds that size it passes through with no prior pairs.
  This budget excludes tool traffic and provider framing. Both generation
  and review see the pairs as `{"user": ..., "assistant": ...}` at the start
  of history. They confer no approval and do not count as current tool results.
- By default no classifier is called. The Python binding accepts
  `run(question, routing=...)` with optional facts from the host. Omit
  `classification` when no classifier ran and pass `None` for an inconclusive
  result. A classification can supply `choice` and `confidence`. Rust applies
  `minConfidence`, `needsReasoning`, the `eligible` list and `rates` keyed by
  tier. If no eligible tier meets the minimum, generation never starts.
- `provider.review(question, proposal, *, tools, history, rubric)` reviews one call
  or answer. Both support `accept`, `retry`, `clarify`, `blocked` and `lookup`.
  Only calls support `arguments`. Clarifications and blockers allow only
  replies for the rest of the turn. A lookup requires a successful read
  and rules out writes. After a rejected answer with read
  evidence, the next generation can use the evidence or request more reads.
  Writes are no longer available for the rest of that turn. If review
  rejects an additional lookup with `retry`, another read must succeed
  before an answer can be reviewed.
- A provider may return `Metered(value, tokens)` for generation, review
  or a prior routing result. Counts come from the host, outside the proposal.
  Rust reports input, output, total and cost separately under `usage`.
  Missing input counts leave `result.usage.input_tokens` unknown even when
  the provider reports a total. A reservation denied before inference has
  zero usage. Without complete totals, `result.usage.total_tokens` is unknown. An optional
  `max_tokens` requires counts on all model calls. Rust charges the full
  response before admitting more work, including approval. Accepted final
  text needs no further work.
- `Metered(value, tokens, charge)` accepts optional provider metadata.
  Rust uses reported USD `cost` first, then estimates from `inputTokens`,
  `cachedInputTokens`, `outputTokens` and the actual model's `rate` per
  million tokens. Selection success rates never change the bill. One
  unpriced model call makes `result.usage.cost` unknown. Decimal arithmetic
  precedes conversion to a numeric total. An optional private account can settle these charges.
- A transport adapter can return `ProviderFailure(reason, retry_after_ms,
  replay_safe=True)` on a failed generation or review, optionally inside `Metered`.
  Rust allows one retry per turn for a replay-safe generation. A transient
  error defaults to 100 ms. Rate limits require an explicit delay. Delays
  must be whole milliseconds between 0 and 1000. On `context_length_exceeded`
  a retry requires a smaller projection of actual read results. The projection
  explicitly marks omissions and preserves small scalar facts when possible.
  The reviewer retains the original results. Other failures stop with
  `unavailable`. Review and tool execution never receive a transport retry.
- Register reads in `tools`. Register writes in `actions` and supply
  `approve(name, args)`. Only literal True permits dispatch. Otherwise the
  result is `confirmation_required` with no saved approval. The application
  enforces permissions and idempotency. A write returns its display string
  directly. Exceptions propagate without an automatic retry.

## Reserve and settle a private test account

The Workers adapter and Python run accept an optional `budget`. Its
`policy` has `tokenLimit`, `costLimit` (USD), `reserveTokens` and
`reserveCost` (USD). All are numbers. Both reserves must be positive.
Bind the budget to a single authenticated account and accounting period
for the entire invocation. Implement `update(change)` as a transaction
that passes the stored JSON object (or null for a new account) to
`change`, commits the returned `account` atomically and returns the whole
result. The callback performs no I/O. The settlement result includes
per-attempt tokens and exact USD strings. See [budget.test.mjs](../eval/turn/budget.test.mjs).

Rust subtracts active holds and actual usage before granting a reservation.
It charges the full response, including failed and cancelled attempts.
Reaching either reserve stops new work. A provider can exceed a reserve
in one response. Missing charges block later reservations until the host
reconciles them. An interrupted process can leave an open hold. Reconcile
it before releasing capacity. A saved write receipt requires no new inference.

Use a `routing` callback for paid classification so admission precedes
the request. Return a Python `Metered` or Workers `{ value, tokens, cost }`
where value is the routing policy including the classification. Static
routing facts require no callback. If no cost is reported, pass input,
cached input and output counts with per-million rates keyed by the selected
generation tier, `classify` or `review`. Use the actual billed model's rates.

## Recover a lost write response

[recovery.py](../examples/python/recovery.py) closes SQLite after committing a reservation,
then reopens it and retrieves the receipt without a model. The optional
`run(question, journal=...)` accepts a host journal bound to one operation ID.
The host must bind the ID to the authenticated caller, budget, application
version and original request including its dialogue snapshot. A new follow-up
needs a new ID even when the question is identical. Recheck current permissions
before disclosing or writing data.

- `load()` returns the saved question and call, or `None` only for a new ID.
  Storage errors must propagate.
- After approval, `claim(question, call)` must atomically record the exact
  request before execution. Only the winner returns `True`. Use the same
  idempotency key in the business service.
- On restart Rust checks the request, action and argument schema. It only
  asks `reconcile(call)` for the business outcome. A completed action needs
  nonblank receipt text on both the first run and recovery. Missing confirmation
  stays blocked without replaying the write. A confirmed non-execution
  requires a new request with a new ID.

The single-shop example assumes a trusted local database. No persistent
protection is provided without a journal. This covers writes only.

### Resume a pending approval

Pass a trusted, nonblank `operation` ID with a journal to opt into resumable
approval. Bind the ID to the authenticated caller, exact original request
and permissions as above. Use a fresh ID when any of these change. Store
only trusted records produced by Rust. Keep storage inaccessible to the model.
The host implements `load()` and `reconcile(call)` as above, plus two atomic
operations returning literal `True` on success.

- `pending(record)` inserts a pending record or verifies an identical pending
  record. Never replace a claim. A later run with the same ID and question
  requests approval of that exact call without another model request.
- `claim(record)` rechecks current authority and atomically consumes approval
  for the exact operation. Insert a new claim or transition a matching pending
  record once. The only permitted change is from pending to claimed. Reject
  a stale decision, changed arguments, lost race or revoked permission.

The approval callback must consult an authenticated decision for the same
operation and arguments. Recheck permissions at the actual business commit
and before disclosing a receipt. The host must enforce idempotency even if
the process dies after claiming. A claimed record can only be reconciled.

## Evidence

[Fourteen synthetic cases](../eval/turn/cases.json) run through both [existing replay
adapters](../eval/replay.mjs), a TypeScript host on Node and workerd,
and Python async functions. The Rust implementation decides when to request
a generation, review one candidate, dispatch an accepted group or stop.
The hosts supply scripted proposals and verdicts. Only host tools touch
the synthetic inventory.

| Case | Required observation |
| --- | --- |
| Correct the SKU | Only the corrected read runs |
| Reject the second read, then correct the pair | No partial dispatch, then two results in proposal order |
| Reserve | Review, host approval of the exact call, one write, receipt, no more generation |
| Reach the spending limit in review | Charge all 71 tokens against a cap of 70 and skip approval and execution |
| Withhold approval | No write after review, even if the model proposed a valid reservation |
| Retry | The same read can be reconsidered |
| Repeat a rejected argument at the step limit | No execution, no second review, exhausted budget |
| Repeat a completed read | One lookup and one read review, then use the existing result |
| Correct a Japanese answer | Reject 4, reuse the count of 12 and answer without a second read |
| Reject the last answer | Stop at the step limit without showing the rejected count |
| Recover an incomplete comparison | Require a new read after a rejected lookup, then use both results |
| Missing reservation details | Ask which wine without reserving anything |
| Unsupported deletion | Explain the blocker without a side effect |
| Redirect a lookup | Only read the requested red wine |

[baseline.mjs](../eval/turn/baseline.mjs) checks the SDK and Workers against explicit
expectations, including token totals. [compare.mjs](../eval/turn/compare.mjs) compares
the Rust hosts with this baseline for offered business tools, calls, reviews, the exact tier per
generation and terminal outcome. The text hosts also match the SDK system
message and ordered review criteria. Workers uses separate criteria for its
terminal tools, checked against the corresponding Core definitions.
The comparison checks approval inputs and the tool outcome. Core renders
a denied write as a completed explanation. The private hosts surface
`confirmation_required` with no text. Returned evidence is checked separately. The Node probe also compares complete
retry sequences directly with Core's `routeModel`.
The Rust hosts replay the SDK's individual synthetic usage reports and compare
token totals and USD cost with Core. The probe receives raw token counts,
reported costs and rates, with estimates withheld. Workers has its own fixed reference
totals. These are accounting checks without live inference.

## What can be shared?

Follow a correction from [cases.json](../eval/turn/cases.json) through [host.ts](../eval/turn/host.ts)
or [host.py](../eval/turn/host.py) to [Turn::advance](src/lib.rs). The [bindings](src/bindings.rs)
decode receipts and encode results. [Scope](src/tool.rs) selects allowed
tools and validates a batch. The turn keeps its validated kind through
review and approval and decides when to retry or stop. The hosts translate
native types, check permissions and format receipts. Try changing a retry to
blacklist the call in an isolated copy. The fourth case must fail.

The first candidate for removing TypeScript code is the completed-read
check in [managed-tools.ts](../sdk/typescript/core/src/providers/ai-sdk/managed-tools.ts)
and [structured-tools.ts](../sdk/typescript/core/src/agent/structured-tools.ts).
Keep it and [progress.ts](../sdk/typescript/core/src/loop/progress.ts) until
transforms, signatures, recovery and user steering work on both bindings.

The [existing journeys](../eval/README.md) cover corrections, fresh
lookups, clarification and stale approvals on TypeScript. Keep those and
the [conformance suite](../test/README.md) as regression checks.
These fixed proposals cannot measure live accuracy or latency. Answer text streaming,
production billing, persisted conversation history and read recovery remain outside the probe.

## Context and corrections

The private Workers adapter accepts the same authorized text pairs in
`prior` as Python. Rust chooses complete pairs under the 16 KiB dialogue
budget. Read results have a separate 16 KiB budget. Each binding reports
the UTF-8 byte length of its compact JSON output before Rust allocates
space. Python uses unescaped Unicode. Newer results take
precedence and omitted results carry an explicit notice. A page with
`restarted: true`, a string `text`, a nullable string `nextCursor` and
a nonempty input cursor hides older pages of the same tool and query
from generation and review. The host retains the original audit records.
After a context overflow, Rust can further reduce visible results for
generation while review retains the original budgeted view.

Supply a `steering` queue in Workers or Python. Its synchronous `peek()`
returns a nonempty correction from the same authorized user without
removing it, or null or None when empty. Its synchronous `ack(text)`
removes that correction only once the next generation accepts it.
At the step or token limit, stale work stops and the correction stays
queued for the next turn. The host polls after successful provider
responses and read batches, before Rust accepts their receipts. Rust
appends the correction to the question, drops the pending proposal and
current read evidence, and allows a fresh lookup. Usage and generation
limits do not reset. Steering closes before approval, claim, execution
of a write or reconciliation. Keep later input for a new turn. When
recovering a journaled write use the question at claim time, including
corrections separated by newlines.

## Progress and interruption

For an offline example see [stream.test.mjs](../eval/turn/stream.test.mjs). The private
Workers adapter accepts an optional async `selected(name)` callback. It emits
only a tentative offered read name. Never treat progress as a completed read
or display unreviewed answer fragments. Abort the signal to stop before
another review or dispatch. The comparison leaves streaming off for both runs.

Workers `onEvent` and Python `on_event` observe the same optional metadata
stream. Rust orders run, stage and tool transitions and rejects selections
from prior generations. Each event carries a per-turn sequence. Tool names
are tentative until execution and no event includes arguments or answers.
The host owns cancellation signals, clocks, identifiers and delivery. A
cancelled write in flight has an unknown outcome until reconciliation.
For provider failures the host can supply a normalized reason or native
HTTP status and machine code. Rust classifies these signals before checking
retry safety. Exception text is never used to authorize a retry.

In Python cancel the task running `Agent.run`. Pending cancellation is delivered
between steps, including after a synchronous approval. Cancellation cannot undo
a remote commit. Resume an interrupted write with its original journal and ID.

## Protected operations without a model

[access.test.mjs](../eval/turn/access.test.mjs) uses the existing MCP server and an
in-process client. It compares listings and direct calls with the same Rust
selection available in the Python wheel. No turn or model is needed.

For each request the host serializes a protected catalog of names and
required permissions, verified token scopes and current application grants.
Rust keeps operations whose every requirement is present in both sets.
A prior listing grants nothing. Recompute the selection for calls. The
host still verifies credentials, tenant, expiry and current membership,
checks inputs and owns final dispatch. An optional `required` list checks endpoint
scopes on the credential. For manual grants, provide `allowedTools` and
a catalog of unprotected names only. Never combine manual grants with
permissions or pass client-supplied JSON as a grant.

The private `can_delegate` check compares requested scopes with the verified
token, current membership and active parent grant, including the issuance
permission and expiry ceiling. The host validates identity, credential
versions, request shape and current revocation state, and owns any token
issuance. The offline test compares these decisions with Core's Auth package
using an in-memory store.

## Compare isolated npm builds

Use the [build prerequisites](#reproduce), Node 22.23.3, workerd from the
lockfile, and a Git checkout with the full history of the [TypeScript
reference](https://github.com/rdlabo-dev/agent-inside/tree/e380600de2bc0bc595467709381374a405f1007d).
Run from the repository root after committing the candidate locally.
The packer builds Git archives of both revisions, so uncommitted changes to
the packages and binding are excluded. The measurement harness comes from
the current working tree. Package installation can contact registries.
The test makes no model requests and publishes nothing.

```sh
out=$(mktemp -d)
node eval/turn/pack-baseline.mjs "$out" &&
  node eval/turn/cold-start.mjs "$out"
```

- `manifest.json` records package and lockfile hashes, public declarations,
  revisions and sizes. The Rust candidate adds private entries for Wasm and
  the direct Workers binding. These are absent from published Core.
  The two consumers install Core, MCP, Zod and Node types without the AI SDK.
- `startup.json` records 30 fresh processes per engine per host. Each pair
  alternates order. Timing begins before spawning Node or workerd and ends
  when the parent sees the first generation request marker. It includes module
  loading and Wasm compilation. The scripted gateway then requires one
  `stock(red)` read and the answer `12`. Missing markers, incomplete runs
  and incorrect reads cannot pass.
- The provisional local limits are 600 KiB for Wasm, 300 KiB of compressed
  Core archive growth and 50 ms for the increase in p95 on each host.
  Compare the 29th sorted sample for Rust with the 29th for TypeScript.
  These measure the two packaged read paths, including their different host
  setup costs. They do not measure live model quality or prove a speedup.
- Separately, `sh eval/turn/build.sh` writes `eval/turn/dist/parity.json`
  with scripted scenario coverage and differences in execution decisions,
  output, termination and usage. Inspect unsupported and untested operations
  before enabling a new route. Neither report authorizes a runtime switch.

## Versioned tools in the Rust replay

The private step protocol accepts a name, optional description, kind and
closed input schema (`parameters` or legacy scalar `fields`). A read can
run after review. A proposal ends with `stop: "proposal"` and the reviewed
call for display. It never dispatches a handler. Only actions require
approval. If supplied, `capabilities.approval` must agree with the kind.
Only an action can enable `capabilities.preview`.

Supply `contractVersion` for previews or a host transform. A tool with
`normalizedParameters` receives one `normalize` request per proposed call.
The host returns its transformed arguments, including defaults. Rust checks
that output schema before comparing duplicates or requesting review. Keep
unsupported schemas on a compatible path selected before starting the turn.
Increment the version whenever the meaning of a saved call changes.

A versioned action requires an operation ID and trusted journal. Return a
preview such as `{"revision":"r1","summary":"Add one guest","changes":{"guests":{"before":2,"after":3}}}`.
Both text fields must be nonblank. Each change contains `before`, `after`
or both. The only optional field is `warnings`, an array of strings. The
compact UTF-8 JSON must fit in 16 KiB.

Show the normalized call and preview to the user. Return false to defer
approval. On resume, recompute the preview from current business data. A
changed preview stops with `confirmation_required` and a new pending record.
Only object key order is ignored. Return the exact pending record under
`approved`, with `authorized` and `valid` set from current permission and
consent expiry checks, and the current revision for a preview. Repeat those
checks when claiming and return the atomically acquired claim under
`claimed` with the same facts.

The host must protect the journal from client edits, enforce permission at
commit time and use `expectedVersion` from the dispatch for conditional writes.
Return `{"status":"version_conflict"}` only when that condition prevented the
write. A retry needs a new operation, preview and consent. An uncertain
outcome requires reconciliation. A recovered claim requests reconciliation.
Legacy Python actions retain their boolean receipts.

The direct Workers adapter requires a trusted journal for actions. Bind
`operation` and `version` to a single authorized operation and contract.
Load `saved` under the application lock. Supply explicit `null` only for a
new operation. Store a returned `pending` record before exposing consent.
The host supplies `authorize(name)`, `approve(pending)` and `claim(record)`.
The last call must compare and set atomically, even on concurrent retries.
Use the same nonempty `budget.scope` on every invocation with a budget.
Recovery bypasses inference and reservation. A claim stays claimed until
the application reconciles the business key through the action’s
`reconcile` callback. Keep journal records and approval callbacks private.
Use the public Workers provider for owner-scoped catalogs, transformed
action inputs or active steering during writes.
