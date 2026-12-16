# Evaluate complete user journeys

Start with the person's goal. “What happens if I cancel?” succeeds when
the person learns the consequences and stays subscribed. “Cancel at the
end of this month” needs different evidence, even for the same account.

This is an implementation plan. The existing [offline checks](README.md#offline-coverage)
and [conformance tests](../test/README.md) are the baseline. The new cases
below are proposed, not measured results.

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
   runtime decision belongs in the [Rust turn core](../runtime/turn/BOUNDARIES.md).
   Model interpretation errors require separate evidence from runtime errors.

## Implementation order

Steps 1–3 are separate evaluation PRs. Apply step 4 to the findings from
each PR. Start with the smallest missing assertion in the named suite. Reuse existing fixtures and avoid a new
scenario language, public API or LLM judge.

### 1. Establish intent and outcome checks

Extend [grading tests](grade.test.mjs) and reuse the scripted providers in
[replay](replay.mjs). Keep the 12 routing questions and their denominator
unchanged. Exercise the AI SDK and direct Workers paths where supported.

- **Subscription.** The [existing intent test](../packages/core/test/intent.test.mjs)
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

### 3. Check consequences, interruption and handoff

Build on [approval fixtures](../test/fixtures/tool-contract/approval.v1.json),
[recovery](../packages/core/test/durable.test.mjs), [steering](../packages/core/test/execution.test.mjs)
and [MCP tests](../packages/mcp/test/server.test.mjs). Reuse the existing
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
- Compare like-for-like runs with the same fixtures and settings. Scripted
  replay checks orchestration. Its synthetic costs and timings cannot
  establish live accuracy, savings or speed. Keep paid comparisons opt-in.

## Checks

Run `npm ci` once and `npm run build` after runtime edits. Run the affected
suite first, then `npm run conformance` and `npm run verify`. The MCP package
tests run under workspace verification. For shared policy changes, rerun
the [native and binding checks](../runtime/turn/README.md#reproduce) on
supported paths and document unsupported combinations.

```sh
node --test eval/grade.test.mjs
node --test test/shared.test.mjs test/conformance.test.mjs
node --test packages/core/test/durable.test.mjs packages/core/test/execution.test.mjs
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
