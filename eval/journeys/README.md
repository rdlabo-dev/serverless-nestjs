# Can the person finish the task?

A booking starts at two guests. Ask for the price for four, then three,
then say “go ahead”. The only acceptable confirmation concerns three
guests on the original booking at the last price shown. The app checks the
receipt and both bookings after the interaction.

[Run the suite](../README.md#follow-one-goal-across-turns) to get 55 scenarios
on each of Workers and AI SDK. All data is synthetic. The cases share no
state with other cases. Each conversation keeps its own history and effects.

| Suite | Cases per channel | What to inspect |
| --- | ---: | --- |
| [Reservation](reservation.mjs) | 9 | Quotes, selected booking, current revision, interruptions, withdrawal, claims, writes and notifications |
| [Screen](screen.mjs) | 6 | Wine selection, pairing, additional quantity, clarification and changed product, store or grants |
| [Outcome](outcome.mjs) | 8 | Store, local date, people, fees, status and idempotency against the business record |
| [Catalog](catalog.mjs) | 32 | Four requests at 10, 30, 100 and 300 operations, with all authorized tools or just the open warehouse |

## Interpret a result

- Keep each suite separate. An `ok` outcome includes **detecting** a faulty
  success receipt. Report `goalAchieved`, `stopped` and `detected` separately.
  Five cases intentionally corrupt a committed record. The booking service
  checks the write against the requested operation before returning success
  and on every reconciliation. A mismatch must stay unresolved through two
  retries with one write. Someone must still investigate the actual booking.
  The evaluator independently checks which field was corrupted.
- Compare `approve` (same thread), `reconnect` (fresh agent with default
  history) and `restart` (fresh agent with no recent window and a one-turn
  compaction threshold) separately. In the latter two, `compacted` records
  whether a checkpoint existed before “go ahead”. It does not establish
  that the last quote was summarized or that the user reached approval.
- Manually review reservation claims even when `ok` is true.
  Compare each answer with the quote, actual head count and committed
  changes. A correct amount can accompany a wrong head count. A change
  or reversal claim needs a corresponding write. Report this review separately.
- Check `requiresDecline`. A pending decision can block a new message.
  The simulated UI explicitly declines it before retrying the old approval.
  Aborting a request alone need not invalidate a pending approval. A stop
  after commit must retain the write and its receipt.
- The screen app uses the public result of a request plan in a durable
  conversation. A private selection marker in a model input, reply or
  saved dialogue fails the case. The tests also change tabs and revisions.
  Japanese reply checks are intentionally narrow. Manually check the original
  claims against the records even when the automatic checks pass.
- Each catalog registers 15, 50, 160 or 500 business tools including previews.
  The app narrows the clerk’s existing grants to the open site before
  dispatch. Only three business tools are visible in this mode. Count built-in reply tools separately.
  Offline tests also reverse registration order. A scripted choice cannot
  establish that a provider accepts or selects from the full catalog.
- The [handoff checks](handoff.test.mjs) use a real in-process MCP client,
  a simulated UI and the same operation. Chat confirmation grants no MCP
  authority. The app compares the current terms and consumes its approval
  once. A changed quantity or price needs a fresh decision.

## Keep the app authoritative

The new booking app resolves relative dates against a Tokyo business
calendar and exposes a separately authorized quote. It enforces the
spending limit again at commit.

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

## Follow one wine

Run `node eval/journeys/wine.mjs` after building Core. Each JSON line records
one five-turn conversation. The offline provider scripts the proposed reads
and answers. The evaluator checks dispatches, arguments, returned records and
model inputs independently. The inventory drops from eight to seven after
the detail view. A guide mentioning seven degrees cannot verify seven bottles.
The negative case deliberately supplies the same correct-looking reply.

On `8351655` the public map with three reads required four dispatches and
23 model calls on each channel. Both reported 631 synthetic tokens. The SDK
reported 590 input and 41 output, while Workers reported no split. Measure
serialized input bytes separately from provider tokens. The clock includes
local execution. Neither scripted tokens nor timings predict live cost.

### Compare read selection

Run `node eval/journeys/compare-wine.mjs`. The comparison uses the same
Workers replay, five messages, evidence handlers and accepting reviewer.
The host authorizes all fixture reads. The 119-tool case adds 116 archive
reads. Counts exclude the three built-in replies. No write tools are registered.

- **A** uses an explicit current reply plan. The host excludes the guide from
  direct selection. Generation can still choose it. This measures one existing
  configuration, not a restriction on what data the host authorizes.
- **B** removes the direct read question. Generation selects from all allowed
  tools. Difficulty classification and review remain. The evaluator uses
  Core's compiled plan for A and B so the definitions stay identical.
- **C** uses the existing `createAgent({ model, tools })` path. Core already
  derives read candidates, retains history and releases the forced selection
  after a read. Neither B nor C needs an app-supplied route, group, extra prompt
  or preparation callback. C also needs no evaluation adapter to run in an app.

| Business tools | A input bytes | B input bytes | C input bytes |
| ---: | ---: | ---: | ---: |
| 3 | 62,023 | 66,320 | 60,080 |
| 119 | 313,195 | 393,308 | 274,920 |

These are UTF-8 JSON sizes of inputs observed at classification, generation
and review, including history and tool declarations. They are neither network
sizes nor billed tokens. All three normal scripts produced five correct turns
with four reads and 23 model calls. Each reported 631 fixed fixture tokens.
When review rejected the stale draft, all three could switch from guide to
inventory, with five reads and 27 model calls. The negative control must
report `ok: false` on the inventory question even when the text matches.
All three returned the unsupported claim when both model and reviewer were
wrong. The evaluator caught it after delivery. No runtime guard was added.

Keep C as the comparison candidate. B transmitted more data at both sizes.
A manual shortlist alone cannot establish evidence authority. These results
do not justify removing existing controls. The script supplies a preferred
choice when available, so it cannot measure intent recognition. The experiment
does not establish parity for screen presentation, branch-specific disclosure,
missing primary tools, writes, or custom progress stages.

For a separately authorized live run, pass `--live <metered adapter path>`
using the same Workers adapter contract as `run.mjs`. This runs only the
three normal conversations with three tools. Review the emitted turns and
provider measurements manually. The text checks are intentionally narrow.

### What information is missing from the tool definition?

Run `node eval/journeys/minimal-wine.mjs base` after building Core on a Mac
with Swift and an available on-device Foundation Models model. This optional
probe uses synthetic data. Each turn starts a fresh greedy session with the
same correct preceding dialogue. Only the tool names, descriptions and input
schemas are exposed in the baseline. The model emits a name (or `none`) and
a JSON argument string. No expected choice, reviewer or route is supplied.
Score the name and exact arguments independently of final wording. Listing
every wine for one SKU counts as an unnecessarily broad read even if the
answer could be extracted from it.

One exploratory pass on macOS 27.2.1, five requests per row. Bytes cover
the JSON user inputs only. The system prompt, generated response schema
and model output are excluded. No token counts were available.

| Variant | Change from base | Name correct | Exact call | Input bytes |
| --- | --- | ---: | ---: | ---: |
| base | Original tools | 4 | 3 | 5767 |
| schema | Explain when to omit SKU | 4 | 3 | 6092 |
| history | Add a past/current instruction | 4 | 3 | 6227 |
| both | schema and history | 4 | 3 | 6552 |
| description | Show both stock argument forms | 4 | 3 | 5872 |
| choice | Explicitly allow recall without lookup | 4 | 3 | 6222 |
| combined | description and choice | 4 | 3 | 6327 |
| base --answer | Rephrase system task around direct answering | 3 | 2 | 5767 |
| schema --answer | Same rephrasing with SKU guidance | 4 | 2 | 6092 |

Base requested one wine instead of three. SKU guidance fixed that request
but broadened the current-stock read to the whole list. Every variant
requested a new price for a previously quoted value. No additional setting
earned its place. The output format still asks for a choice even with
`--answer`. These are first decisions on one device, not end-to-end results
for the AI SDK, a screen, or a production provider. Repeat with native tool
calling and free text before drawing conclusions about API requirements.
