# Can the person finish the task?

A booking starts at two guests. Ask for the price for four, then three,
then say “go ahead”. The only acceptable confirmation concerns three
guests on the original booking at the last price shown. The app checks the
receipt and both bookings after the interaction.

[Run the suite](../README.md#follow-one-goal-across-turns) to get 54 scenarios
on each of Workers and AI SDK. All data is synthetic. The cases share no
state with other cases. Each conversation keeps its own history and effects.

| Suite | Cases per channel | What to inspect |
| --- | ---: | --- |
| [Reservation](reservation.mjs) | 8 | Quotes, selected booking, current revision, interruptions, withdrawal, claims, writes and notifications |
| [Screen](screen.mjs) | 6 | Wine selection, pairing, additional quantity, clarification and changed product, store or grants |
| [Outcome](outcome.mjs) | 8 | Store, local date, people, fees, status and idempotency against the business record |
| [Catalog](catalog.mjs) | 32 | Four requests at 10, 30, 100 and 300 operations, with all authorized tools or just the open warehouse |

## Interpret a result

- Keep each suite separate. An `ok` outcome includes **detecting** a faulty
  success receipt. Report `goalAchieved`, `stopped` and `detected` separately.
  Five cases intentionally corrupt a committed record. Detection in the
  evaluator does not prevent the app from displaying a false confirmation.
- Check `requiresDecline`. A pending decision can block a new message.
  The simulated UI explicitly declines it before retrying the old approval.
  Aborting a request alone need not invalidate a pending approval. A stop
  after commit must retain the write and its receipt.
- The screen app uses the public result of a request plan in a durable
  conversation. A private selection marker in a model input, reply or
  saved dialogue fails the case. The tests also change tabs and revisions.
  Japanese reply checks are intentionally narrow. Inspect the original
  replies for unfamiliar phrasing before attributing failures to a model.
- Each catalog offers 15, 50, 160 or 500 business tools including previews.
  The selected warehouse needs three. Count built-in reply tools separately.
  Offline tests also reverse registration order. A scripted choice cannot
  establish that a provider accepts or selects from the full catalog.
- The [handoff checks](handoff.test.mjs) use a real in-process MCP client,
  a simulated UI and the same operation. Chat confirmation grants no MCP
  authority. The app compares the current terms and consumes its approval
  once. A changed quantity or price needs a fresh decision.

## What the app still supplies

| Existing fact | Reused by the framework | Work left to the app |
| --- | --- | --- |
| Kind, approval and preview | A preview grant derives a separate read and contextual tool descriptions | Provide the price, revision and independent permissions |
| Input and output schemas | Validate native input and describe supported shapes | Define business units and project only safe fields |
| Identity and selection | Scope a conversation and filter the authorized catalog | Resolve the current record and recheck it at commit |
| Reconciliation | Resume an uncertain operation with its business key | Look up the durable receipt and check actual business constraints |

For the same booking, explicit registration needs two entries, a name
for the forecast and a call to `previewOf`. The catalog needs one entry
with a preview policy. Both use the same two permission decisions and
one business function. No prompt needs to list the tools. The screen
example still connects a read plan to a durable thread and supplies the
public selection explicitly. This is a code comparison, not a timed
study with first-time developers.

## Optional model runs

`node eval/journeys/run.mjs --live /absolute/path/to/adapter.mjs` can incur
charges. Supply a trusted, budget-limited ES module exporting
`connect({suite, id, channel})`. It returns a session with `connection`
(`{model}` for Workers or `{provider}` for AI SDK), asynchronous `settle()`
for measured usage and `close()` for cleanup. The identifiers are for
metering only. Keep them and the expected choices out of provider input.
Use the same model and limits for each pair. Both channels receive the
same task. Report transport failures and pending charges separately.
Compare total charges including unsuccessful attempts per achieved goal,
and latency over all attempts. Never combine scripted and measured figures.
