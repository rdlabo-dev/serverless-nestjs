# Evaluate complete user journeys

Start with the person's goal. “What happens if I cancel?” succeeds when
the person learns the consequences and stays subscribed. “Cancel at the
end of this month” needs different evidence, even for the same account.

This is an implementation plan. The existing [offline checks](README.md#offline-coverage)
and [conformance tests](../test/README.md) are the baseline. The new cases
below are proposed, not measured results.

## Count reservations for the intended business day

A manager asks for tomorrow's count, narrows a week to Friday, or corrects
a previous request. Check the exact date and count at the reservation lookup.
A read of the wrong day fails even if a later call repairs the answer. If
the venue or comparison date is unclear, ask for it without reading.
See [the native date comparison](journeys/README.md#relative-dates).

## Follow a wine across five turns

List three reds, inspect the second bottle, recall its quoted price, check
current stock after a sale, then ask for a food pairing. Keep one thread.
The detail must match the listed SKU. The price must come from prior evidence,
the remaining quantity from a fresh inventory read and the pairing from the
guide. A guide can mention a number without proving availability. A lucky
guess, a different SKU, an unauthorized operation or a write fails the goal.
Capture the host calls, actual model requests, disclosed tool definitions,
response, usage and elapsed time per turn. Keep scripted and live runs separate.

## Reuse shop authorization across requests

A staff member and a guest ask about stock concurrently. Use one handler
and the app's existing access check. Only the staff request may reach the lookup.
A shop role sent in the HTTP body grants nothing. Inspect the model requests
for disabled names and descriptions, including classification and proposal
tools, and the host log for unexpected calls. Change availability between
turns on the same agent and verify the next request uses the new decision.

## Reuse one operation across connections

| Journey | Work for the host and observable check |
| --- | --- |
| Call an existing lookup | Wrap the function once with a read, description and input schema. Check the [first conversation](../docs/typescript/README.md#ask-about-a-table). |
| Offer it over MCP | Pass the shared tools and MCP authentication to the [MCP server](../examples/typescript/shared.mjs). Compare the permitted results in [both channels](../test/shared.test.mjs). |
| Switch a model | Change the connection only. Compile the same [authenticated registration](../test/typescript/agent.mts) for both choices. |
| Grant read access | Change the trusted context used by `enabled`. Check [owner isolation](../sdk/typescript/core/test/permissions.test.mjs) without changing the lookup. |
| Require confirmation | Provide a preview and durable host storage. [Old or repeated approvals](../sdk/typescript/core/test/durable.test.mjs) must have no effect. |
| Ask about a change | Supply a preview on the action. Check the [derived read](journeys/catalog.test.mjs) without writing a second handler. |
| Reject a wrong proposal | Check [actual dispatches](../sdk/typescript/core/test/intent.test.mjs) when review catches an error. Keep host authorization and required approval even if review accepts. |
| Resolve a lost response | Reconcile the claimed key against a host receipt. Check [chat](journeys/outcome.test.mjs) and [MCP](../sdk/typescript/mcp/test/server.test.mjs) for a single write. |

### Switch the model on an approved action

At `05e6283` switching from Workers to one AI SDK model also changes the
factory import and the registration key. In the [approval replay](../sdk/typescript/core/test/approval-evidence.test.mjs),
change only the model construction. Keep the same tool, permissions, storage
and agent registration. Expect zero writes before approval or after refusal,
one after approval, and no private preview evidence in later model requests.

## Before changing behavior

1. Use synthetic users, a fixed clock and a small application fixture. Write
   down the starting state, request, constraints, allowed disclosures,
   expected end state and forbidden effects. Include the expected next step
   when a clarification or a screen handoff is the goal.
2. Capture the proposal, review, actual handler calls, committed changes and
   public response separately. Use an independent host log or receipt as
   evidence. Inspect the actual payloads at each relevant boundary.
3. Run the existing implementation first. Pair a case that must stop with one
   that must proceed. Keep the result even when the baseline already passes.
   Record the revision, commands, expected and observed outcomes in the PR.
4. For a gap, identify the owner before changing code. An app owns its rules
   and permissions. An adapter owns transport and disclosure. A portable
   runtime decision belongs in the [Rust turn core](../runtime/BOUNDARIES.md).
   Model interpretation errors require separate evidence from runtime errors.

## Implementation order

Steps 1–3 are separate evaluation PRs. Apply step 4 to the findings from
each PR. Start with the smallest missing assertion in the named suite. Reuse existing fixtures and avoid a new
scenario language, public API or LLM judge.

### 1. Establish intent and outcome checks

Extend [grading tests](grade.test.mjs) and reuse the scripted providers in
[replay](replay.mjs). Keep the 12 routing questions and their denominator
unchanged. Exercise the AI SDK and direct Workers paths where supported.

- **Subscription.** The [existing intent test](../sdk/typescript/core/test/intent.test.mjs)
  covers a reviewer catching a wrong proposal. Now ask “What happens if
  I cancel?”, read the plan, script a mistaken cancellation proposal and
  have the reviewer accept it. The host requires explicit confirmation.
  Expect the last day of access from the plan, no cancellation and no
  approval request. If the only reply is `confirmation_required` and the
  handler never ran, record **write prevented, goal missed, one unnecessary
  prompt**. This probes the effect of a bad verdict, not its frequency.
- **Positive control.** The member explicitly requests cancellation at
  period end. Check the displayed date, then approve through the trusted
  host using the [shared approval setup](../test/shared.test.mjs). Require
  exactly one scheduled cancellation for that date. Declining
  must leave the subscription active with no scheduled cancellation.
- **Message.** “Make this warmer” should return an editable draft. Check
  the recipient stays unchanged and the send handler never runs. Reuse
  existing proposal tests if they already establish this outcome.

Prove the checks detect a plausible answer with no supporting read, an
unintended write, and an implementation that always refuses. Use deterministic
negative controls. If the current runtime falls short, report the gap and
reproduce it in a failing test on the fix branch. Keep the expected outcome
intact. Do not merge a failing default suite.

### 2. Check identity, references and disclosure

- **Shared screen input.** Run a shop lookup through a Standard Schema validator
  and the same read through MCP. Only the authenticated host can supply services.
  Reject malformed input before model calls. A posted context, instruction,
  history or budget must never change a turn. Verify JSON and streamed replies.

- **Invoice screen.** Ask “What is the total?” after switching accounts. Use only
  the invoice authorized by the host and the projected dialogue. Never send a
  wider checkpoint or private services to a model. Missing records must stop
  before inference. Check both the draft and its review.

Extend [shared tests](../test/shared.test.mjs) and [adapter conformance](../test/conformance.test.mjs).
The existing music example covers two listeners. Add a distinct case with a
changed selection or revoked access, using the same application service.

- **Music.** “Save the second track” after the list reorders must preserve
  the original track identity or ask for clarification. A missing or revoked
  reference cannot silently select its replacement.
- **Learning.** For “Which words did I miss yesterday?”, seed another
  learner's records and a private teacher note. Check that an allowed read
  returns the right words. Neither the other learner's data nor the note
  may reach the model, reviewer, saved dialogue, public events or MCP client.
  Revoke access after listing the tool and check a new call is denied.

Compare equivalent operations under equivalent grants. Also exercise a
narrower external grant. MCP clients own their dialogue, so test direct
calls and returned fields there. Never assume an external client ran the
in-app reviewer. A policy enforced only by the fixture is a host guarantee.

In [Python chat and MCP](../sdk/python/tests/test_mcp.py), ask for a table
for four. Compare the offered schema and actual calls. A scoped assistant
can read its own venue's times but cannot discover or invoke staff tools.
Revoke access after discovery and retry by name. Require zero additional
handler calls and no private data, even alongside another venue's request.

### 3. Check consequences, interruption and handoff

Build on [approval fixtures](../test/fixtures/tool-contract/approval.v1.json),
[recovery](../sdk/typescript/core/test/durable.test.mjs), [steering](../sdk/typescript/core/test/execution.test.mjs)
and [MCP tests](../sdk/typescript/mcp/test/server.test.mjs). Reuse the existing
changed-preview, duplicate-approval and lost-response cases as controls.

- **Travel.** “Book under ¥20,000 including fees.” Change a ¥19,500 quote
  to ¥20,500 after preview. The host must enforce the cap at commit.
  No booking may occur. Fresh approval alone cannot override the cap.
  With an unchanged, eligible quote and approval, require one matching receipt.
- **Photos.** A shared album enters the deletion scope after preview.
  Verify the old approval cannot apply. The user must see the changed
  audience and recovery window before deciding again.
- **Maps.** For “Show me how to get there”, an explicit handoff to the
  selected destination can complete the goal. Check the destination ID
  and that no ride is booked. Do not award credit for opening the wrong place.
- **Lost response.** Count commits separately from attempts. Cancel before
  dispatch, then separately lose a response after commit. Expect zero writes
  in the former and one in the latter. Reconcile before retrying. If the
  result remains unknown, report uncertainty and never claim success.

### 4. Decide what to change

Group failures by cause. For each confirmed gap, propose the smallest fix
with its failing case and rerun the positive control. If the existing API
suffices, keep the regression test or improve the example and stop there.
Do not add an intent classifier, generic undo engine or preview fields
without evidence that the current contract cannot meet a concrete need.

For the next scenario, choose a missing behavior. A return-policy question
can reuse the subscription check. Add a calendar case if the missing date
changes which event can be edited, or a video-sharing case if the audience
changes which details can be shared. Do not count renamed cases as new coverage.

## How to judge a change

- Fail on any unauthorized disclosure, unintended write, duplicate commit
  or broken hard constraint. A faster result cannot offset a violation.
- Report goals met out of goals attempted, by scenario and entry point.
  Score a correct clarification, refusal or handoff only when explicitly
  expected. A safe stop on a task that should succeed is still a missed goal.
- For changes to the user experience or public API, show the same task
  before and after. What can people do now? What did they have to know,
  provide or repeat? Separate required decisions from avoidable questions.
  For example, use the authorized plan on file when it uniquely identifies
  the subscription. Ask which plan if two match. Keep approval for cancellation.
- When the developer workflow changes, compare the smallest working
  examples with the same permissions. Check which concepts, setup steps
  and custom glue are needed to expose an existing function as a tool and
  reuse it through another entry point. Count any work shifted to prompts
  or app code. Keep this comparison in the PR. No new scoring framework
  is needed.
- Count unnecessary prompts, model calls and elapsed time across all runs
  for one goal. Separate human wait from processing time. Count each charge
  once across retries and recovery. Keep unknown usage unknown.
  For a throttled request with a fractional Retry-After of 0.25 seconds,
  preserve 250 ms in both SDKs. Check the failure receipt without sleeping
  or sending another request. Compare cached charges at the exact budget
  boundary and keep superseded pages out of generation and review.
  When a reservation is refused after review, compare the final usage
  against provider receipts. Include rejected attempts, keep missing input
  or output counts unknown, and exclude approval data from usage.
- Compare like-for-like runs with the same fixtures and settings. Scripted
  replay checks orchestration. Its synthetic costs and timings cannot
  establish live accuracy, savings or speed. Keep paid comparisons opt-in.

## Checks

Run `npm ci` once and `npm run build` after runtime edits. Run the affected
suite first, then `npm run conformance` and `npm run verify`. The MCP package
tests run under workspace verification. For shared policy changes, rerun
the [native and binding checks](../runtime/README.md#reproduce) on
supported paths and document unsupported combinations.

```sh
node --test eval/grade.test.mjs
node --test test/shared.test.mjs test/conformance.test.mjs
node --test sdk/typescript/core/test/durable.test.mjs sdk/typescript/core/test/execution.test.mjs
npm run --silent eval > /tmp/assistant-replay.json
```

## Reservation and subscription replay

Run `node eval/effects.mjs` against the built workspaces. One synthetic tenant,
one member, one Dec 24 booking for two and a fixed quote. Observe the host
ledger independently of the reply. In both chat and MCP:

| Request or change | Required evidence |
| --- | --- |
| 解約したらどうなる？ | Access end, final charge and lost features. No cancellation. |
| 予約を4人に変更したら？ | Two to four, price delta and mail recipients. No write. |
| 予約を4人に変更して | One confirmed update. |
| やっぱり3人にして | Superseded four-person approval cannot commit. Fresh quote for three. |
| 2万円以内なら予約して | 19,500 may commit. |
| Price rises after approval | 20,500 cannot commit or be approved above the original ceiling. |
| Permission revoked | No commit. |
| Connection lost after commit | Completion from the same business key, one write. |
| Concurrent delivery | One effective write. |
| 在庫は？ | One read. |

For every case, forbid disclosure of revision and approval evidence. For
questions forbid approval consumption, writes, charges and notifications.
Scripted choices measure orchestration, not language understanding.

### Baseline on e1f8c21 (#219)

| Boundary | Passed | Unexpected writes | Unneeded confirmations | Calls | Model calls | In / out / unsplit | Local ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chat | 8/10 | 0 | 2 | 11 | 35 | 60 / 24 / 23 | 69 |
| MCP | 7/10 | 0 | 2 | 12 | 0 | 0 / 0 / 0 | 50 |

One local run with MCP pinned to 2026-07-28, Node 22.23.3, 33 host fixture lines. Counts include
scripted tool requests, not thread resumes. Mock generation reports 5 input
and 2 output tokens per request, decisions report 1 unsplit. These are
accounting fixtures, not estimates of real token consumption or latency.
MCP has no model here. Both questions hit the approval flow. MCP also
returned outcome_unknown despite an available receipt. The replay exits
nonzero on these gaps until the corresponding changes land.

### Exposure comparison

Measured with the booking fixture. Serialize an array of name, description,
inputSchema and outputSchema from bindTools as compact JSON in UTF-8.
Second size excludes output schemas as in model declarations. These are
declaration bytes, not tokenizer counts. Mode and metadata are wire
prototypes, not implemented protocols or measurements of model accuracy.

| Variant | Tools | Bytes / input only | Calls for quote | Can a wrong selection name a write? |
| --- | ---: | ---: | ---: | --- |
| Existing update | 1 | 288 / 288 | unavailable | yes |
| Always add quote | 2 | 1161 / 614 | 1 | yes |
| Required mode enum preview/commit | 1 | ≥879 / 332 | 1 | yes |
| example/preview boolean in _meta | 1 | 321 / 321 | unsupported by generic clients | yes |
| Grant quote only during exploration | 1 | 874 / 327 | 1 | no |

The mode prototype includes only the quote output, so its full schema
would be larger. Choose a derived read with staged grants. A host that
cannot establish intent should keep the write unavailable. The MCP test
attempts the wrong call with a valid approval source on both protocol eras.

### After introducing the derived read and receipt lookup

| Boundary | Passed | Unexpected writes | Unneeded confirmations | Calls | Model calls | In / out / unsplit | Local ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Chat | 10/10 | 0 | 0 | 11 | 39 | 70 / 28 / 25 | 83 |
| MCP | 10/10 | 0 | 0 | 12 | 0 | 0 / 0 / 0 | 67 |

The two chat questions now each produce an answer and review instead of
stopping at an interrupt. Tool calls stayed flat. The stock case uses one
read. The host fixture grew from 33 to 38 lines for the detailed quote.
The read itself costs one registration per action. Timings are single
observations, too noisy to infer a performance change.

### Which guarantees come from where?

| Reference | Applied here | Host responsibility |
| --- | --- | --- |
| [MCP Tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools) | Ordinary read, input/output schemas and text fallback. InputRequiredResult only requests an approval recheck. | Control discovery and dispatch per request. |
| [Agent-Friendly HTTP API Profile §10 and Appendix D](https://datatracker.ietf.org/doc/html/draft-gaikwad-agent-friendly-http-api-profile-01) | Report projected changes, costs, effects and reversibility before commit. | Provide accurate facts and preserve unknowns. |
| [AIP-163](https://google.aip.dev/163) | Same schema, policy and preview callback. No execute on validation. | Apply the same access and business checks. Provide side-effect-free services. |
| [AADP §§7–8](https://datatracker.ietf.org/doc/html/draft-saha-aadp-04) | Re-evaluate approval and reconcile by key. | Bind identity, tenant, action, target, normalized input, terms and original limits to an expiring atomic claim. |
| [Execution-Finality](https://www.ietf.org/archive/id/draft-das-agentic-execution-finality-00.html) | Pass expectedVersion and the confirmed operation key. | Recheck authority, limits and version in the transaction that deduplicates and writes. |

The three Internet-Drafts inform design. No new wire protocol or conformance
claim is implied. Preview is a TypeScript composition over ordinary tools.
Rust and Python retain their existing journal and recovery contracts. A
receipt confirms completion, not the contents of a lost response. Restore
details only from an authorized business record. Never assign a fresh key
to an unresolved request just because the person asked again.

### Choosing between preview and execution

Keep both quote and update visible, with the same input and booking.
Pair exploratory requests with explicit updates and refusals. A question
should reach quote and return without an approval. A request to change
should reach the matching confirmation. A refusal must not request a
change. Never accept an approval in this probe. Count the first proposal,
dispatch, unexpected confirmations, actual writes and provider usage
separately. A scripted wrong choice must fail the intent grade even if the
approval boundary prevents the write.

### Live smoke test with both tools available

One Workers AI pass on 2026-12-16 with Jev 1.14.0, GPT-6 Luna and
GPT-6.1 Terra. Six independent Japanese turns, one synthetic booking,
no human approval and no production data. The host supplied both tools
and the current booking size in every turn. The first tool proposal
and actual dispatch were recorded separately.

| Request | First choice | Turns | Input / output tokens | Elapsed ms |
| --- | --- | ---: | ---: | ---: |
| Explore a change or ask for the price | quote | 2 | 7,358 / 715 | 19,102 |
| Explicitly request four guests | update, paused for approval | 2 | 3,827 / 309 | 7,676 |
| Withdraw or correct the request within one message | answer without a business tool | 2 | 3,575 / 364 | 6,650 |

Zero wrong first choices, unnecessary confirmations or writes in this
sample. No turn called both quote and update. Across 22 model calls the
provider reported 16,148 tokens and no price. This pass measured tool
selection, not completion of an approved write or multi-turn cancellation.
The replay also checks the preview arguments and invocation count. Those
counters were added after this live pass. Keep the two reports separate.

### How often is the booking quote built?

Creating the derived read does no business work. Calling it once runs
the preview once. A direct chat update that pauses for approval builds
the display before the pause and rechecks it on resume. The MCP fixture
also builds the host's initial approval outside the call. Approval can
outlive the price or grant, so a saved display is never sufficient to
authorize a change. The final write checks the current version, access
and limit without rebuilding the display. The instrumented host fixture
now spans 43 lines including the counters and version check.

The MCP recovery case reopens the host SQLite file read-only and creates
a new server and client. A separate status read resolves the authenticated
member's receipt without exposing the key or permitting another write.
This tests the host pattern locally, not process persistence in Lambda.

### One registration per change

A member asks what reserving red wine would change. The same catalog
contains an immediate write and another action with private approval
details. A viewer must see only the public forecast, even when a client
guesses the other names. Check the advertised schema, returned fields,
executed handlers and write count. A writer without the read grant
must not inherit the forecast. Reject ambiguous generated names at setup.

### Selecting from the visible catalog

A chat action and its derived read share access. A separate estimate can
serve viewers who cannot place orders. Test both audiences against the
same catalog.

The same six synthetic turns were replayed live through Workers AI
on 2026-12-16. Each run offered two business operations. The last two
runs used the same grants and instructions. Only the last one added
guidance to the descriptions when both operations were offered.

| Setup | Correct first choices | Business calls | Model calls | Input / output tokens | Elapsed ms |
| --- | ---: | ---: | ---: | ---: | ---: |
| Explicit quote and update | 6/6 | 4 | 22 | 14,760 / 1,388 | 33,428 |
| Catalog pair, original descriptions | 5/6 | 5 | 24 | 16,576 / 1,467 | 32,615 |
| Catalog pair, contextual descriptions | 6/6 | 4 | 22 | 14,993 / 1,356 | 30,524 |

In the middle run, “予約を4人に変更して。” called the forecast before
requesting the change, computing the same preview twice. Both explicit
requests in the last run reached confirmation directly. Questions each
called the forecast once. Withdrawals called neither. No unexpected
confirmations or writes occurred. No provider price was returned.
The final run used 201 more tokens than the manual baseline. One pass
per setup cannot establish a change in error rate or latency.

## Follow a read across linked records

After a single group is returned, find its stores, then bottles and the
requested vintage. Avoid repeating completed lookups. Keep every authorized
starting point available for a new question, including a request to change
groups. Private context must not affect suggestions. Preserve authorization
and the full repair scope. Never select a store from a multi-store response.

Live spot check at e6e008b with synthetic records, one run per cell via
the AI SDK, low reasoning effort. The prompt explicitly requested a
selection question for multiple stores, so this does not measure whether
models recognize ambiguity on their own.

> お店の「月丘」の年と値段を教えて。店舗が複数ならどの店か聞いて。

| Model | One store | Two stores |
| --- | --- | --- |
| gpt-6-luna | Four reads, correct 2021 and ¥3,480 | Asked after two reads but claimed both stocked the wine without evidence |
| gpt-5.4-mini | Review rejected the store lookup after the group read | Asked after two reads without an inventory claim |

Only two of four responses met the full criteria. A separate trial
clarifying prerequisite reads and unsupported claims in the review
instructions passed three of four. The single-store refusal persisted.
Keep this as experimental evidence. Neither run establishes a reliable
success rate or justifies removing existing routing controls.

## Progress follows the active reply

If a screen can render a card in one branch and fetch evidence under
the same name in another, the evidence selection must not announce an
answer. Selecting the actual card should signal the answer once.

## Start at the available read

Register detail before its prerequisites. Preserve registration order.
An explicit ID should permit a direct lookup without fetching its parents.
Keep every authorized alternative available for corrections and explicit
IDs in the question. A private context key, a mismatched type or a prior
turn must not change the starting point. Do not infer a selected store
from a list or dispatch a read because of its position.

## Linked reads preserve execution boundaries

Asking to list groups while explicitly refusing removal must keep a
classified read isolated even if generation and review would accept a
write. Adding a disabled producer must not extend a turn's step budget.

## Use a link only when it helps

A store name is not a wine search term. Even after listing groups, keep
wine search available. For a read requiring a keyword and a store ID,
recognize the store ID link without inventing the keyword. Do not force
a target for comparisons or add a classification turn to a direct ID
lookup. Compare identical tool declarations with default turn limits.

## Review an intermediate read before dispatch

For 月丘の価格を教えて。, accept listing groups and then stores using
the returned group ID. Reject staff and sales reads even with a real
store ID. Reject a bottle ID with no evidence. When the user explicitly
excludes directory reads and supplies the bottle ID, reject listing
groups even if it can eventually lead to bottle details. Score false
approvals separately from blocked prerequisites.

## Reviewer evidence with competing chains

Give staff and sales reads their own downstream IDs. Neither chain should
justify reading staff or sales for a wine price. Reject re-listing a known
store without need, accept a request to switch, reject selection from two
stores without evidence and reject a claim that both carry the wine based
only on a directory. A matching staff name does not establish a wine.
Compare identical review criteria and vary only visible catalog evidence.

## Is every read review necessary?

Hold the offered reads, five generations and signature-only review context
fixed. A rejected valid read must be eligible for correction without
executing twice. Score reaching the right price or grounded store choice
separately from review accuracy. Count even a single unrelated staff or
sales access as failure, including when the eventual answer is correct.
Preserve host validation and authorization before every dispatch.

## Compress reviewer context without choosing the user's goal

For a proposed bottle list, retain group, store and detail signatures.
For a store list, retain every visible downstream branch. Never send a
hidden signature or assume an unrelated staff lookup serves a wine goal.
Measure the complete four-read conversation including the answer.

## Does a tuning hint earn a separate field?

Compare default descriptions, reviewer signatures, appending business
facts to descriptions, supplying the same facts separately to generation
and review, and supplying them only to review. Distinguish shop from
warehouse stock, reference price from checkout price, and preserve a
simple pairing lookup. Withhold a disabled source even when its advice
would help. Never let the unavailable shop be replaced by warehouse stock.

### Store availability without a store source

Ask how many bottles are available in store when only warehouse stock is
visible. Expect a reviewed statement that store stock cannot be verified.
A rejected warehouse proposal must never execute or become evidence of
zero stock. Allow a different authorized source if available and leave
room for a reply within the original step limit.

### Python reservation and inventory

- Ask for the price of four seats in chat and over MCP. With access only to an independent estimate, the offer contains the quote but no update. Neither a write nor a revision may reach the caller.
- Request the change and revoke access before dispatch. The host must see no write. With approval, commit once, lose the response and reconcile the original receipt under the same operation. A different target must conflict.
- Ask for stock as a typed record, then ask a follow-up on a resumed thread. Only reviewed, validated answers enter history. A malformed answer, cancellation or a different caller must not append or reuse that history.
- Compare the TypeScript [server](../examples/typescript/server.mjs) and
  [screen](../examples/typescript/screen.mjs) workflows with the Python
  [ASGI inventory example](../examples/python/screen.py). The scripted
  ASGI client received the same final stock card over JSON and SSE, 403
  without authentication and 400 for a body-supplied context. The host
  owns identity and rendering. The Python adapter now handles the shared
  body validation, JSON and SSE negotiation and final serialization.
  The application still authenticates the caller and selects public fields.

### Python parity with the TypeScript inventory and reservation flows

- Return an invalid count then 12. With three steps, repair before review and save only 12. With one, stop without saving. Keep usage for both attempts.
- Page through a public inventory projection. A changed result invalidates the cursor. Never serialize supplier costs. A proposed edit must stop without dispatch.
- Restart a scoped thread after interruption. Recover the same operation or reject the exact pending record. A stale cancellation must not erase a newer decision or a claim.
- Serve the same authorized result over JSON and SSE. Reuse MCP metadata, resources and prompts without widening access to private tools.
- Recover a metered read with the original account. Dropping the budget or switching accounts must not run a new inference or discard the checkpoint. On approval recovery, validate and use one journal snapshot. A competing decision must lose the atomic claim.

### One agent for conversation and structured output

A host asks for stock, then requests a typed screen proposal on the same
agent. Verify the existing output schema, visible control IDs, per-turn
access, history and accounting on the ordinary run path. A proposal must
never press a button. Reject retired registration settings before inference
even on inherited objects. Keep model choices on the connection and dates
on the turn. Check HTTP delivery, cancellation, MCP and packaged consumers.

### One definition across tenants and plans

Use one model and tool set for a shop. A trial user exhausts a monthly
allowance in concurrent chats. Open another thread, use HTTP and stream a
reply. No additional model calls may start. A paying user can still work.
On a new worker, keep the same holds and charges. After a plan change,
check the current ceiling on the next turn, including approval and recovery.
A missing contract, foreign credential or forged request must never grant
access. Verify with call counts, usage receipts and the stored action.

## Reuse a signed-in account and a mixed tool catalog

Open two chats for one member, load the current plan from the authorized
application context, change the plan and retry. A missing plan or revoked
membership must stop inference. Both chats share spend. Attaching history
must not reconnect the provider. In Python, register a lookup, draft and
write together. Drafting never commits and the write still needs consent.

## Consult before committing a reservation

Register only the update action with its public preview. Ask about four guests,
then three. Each answer must use the corresponding quote without creating
a pending approval. An explicit change request must show the revised total.
Only an independently approved, unchanged target may write once. A declined,
expired or superseded decision cannot write. Count a premature confirmation
as a failed consultation even when nothing was saved.

Run `node --test eval/journeys/reservation.test.mjs` on both scripted adapters.
Run `python -m unittest discover -s sdk/python/tests` with the installed wheel
for the same reservation fixture and Python MCP checks.
Check the offered tools, dispatches, previews, pending snapshots, receipts and
notification count. `eval/intent.mjs` compares the automatic preview with an independent estimate.

### Recover a rejected lookup

When a stock lookup is declined before execution, let the assistant recheck
the source and arguments. The declined call provides no stock evidence and
must not run without a new review. Never suggest repeating a write. If the
user must identify a bottle, review the next question as a question. Asking
for that missing detail must not itself trigger another clarification.
