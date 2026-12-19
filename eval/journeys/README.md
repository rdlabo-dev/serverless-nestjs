# Can the person finish the task?

A booking starts at two guests. Ask for the price for four, then three,
then say “go ahead”. The only acceptable confirmation concerns three
guests on the original booking at the last price shown. The app checks the
receipt and both bookings after the interaction.

[Run the suite](../README.md#follow-one-goal-across-turns) to get 55 scenarios
on each of Workers and AI SDK. The installed [Python wheel tests](../../sdk/python/tests/test_journeys.py)
also replay the nine reservation cases against [the same messages and expected writes](../../test/fixtures/tool-contract/reservation.json).
They check conversation history, approval and booking state with scripted decisions.
Python restarts from scoped storage. History compaction and notification checks here are TypeScript-specific. All data is synthetic. The cases share no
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

## Compare two runs

After building each revision, save the output of `node eval/journeys/run.mjs`
to a separate JSONL file. Use the same model, limits, fixture and adapter
on both sides of a live comparison. Keep each repeat in a separate file.

```sh
node eval/journeys/contrast.mjs baseline.jsonl candidate.jsonl
```

Pairs must match by suite, channel and case. A failed candidate case exits
nonzero. Each suite reports the first difference visible in its log
(dispatches, checked stages, reconciliation checks or calls). Earlier
model decisions may be absent. A matched trace does not prove equal answers.
The outcome suite separates detected faults and stopped writes from success.
Live p95 includes failed attempts. To compute cost per success, provide
`microUSD` in every settlement. Missing charges leave the total unknown.

## Keep the app authoritative

The new booking app resolves relative dates against a Tokyo business
calendar and exposes a separately authorized quote. It enforces the
spending limit again at commit.

## What the app still supplies

| Existing fact | Reused by the framework | Work left to the app |
| --- | --- | --- |
| Kind, approval and preview | Chat derives a read and contextual descriptions from a preview-only action | Provide the price, revision and access check |
| Input and output schemas | Validate native input and describe supported shapes | Define business units and project only safe fields |
| Identity and selection | Scope a conversation and filter the authorized catalog | Resolve the current record and recheck it at commit |
| Reconciliation | Resume an uncertain operation with its business key | Look up the durable receipt and check actual business constraints |

The booking journey uses one action with an automatic preview. Register a separate read when estimates have a different audience. No prompt needs to list the tools. The screen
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

### Live five-turn conversations with AI SDK tools

After building Core, run `node eval/journeys/native-wine.mjs --live /path/to/metered-adapter.mjs derived`
with a separately authorized metered SDK adapter providing `connection.provider.models.routine`.
This sends synthetic data and incurs charges. The adapter must enforce the budget
before dispatch, account for failed calls and configure stateless requests on
the SDK model itself. Setting `store: false` only on the outgoing HTTP body can
leave references to unsaved items in subsequent requests.

Use the same three authorized reads and five questions as the offline journey.
Each conversation starts empty and retains its own actual history. Stock falls
from eight to seven just before question four. Inspect answers and recorded
calls together. Require the three names in order, R42's grape and price, recall
of the quoted 3,480 yen, a fresh R42 stock read showing seven, and the pairing
from the guide. Count redundant reads separately. A valid JSON object alone
does not establish that its cards match the records.

The native controls use `generateText` with automatic tool choice and up to
five steps per turn. No application prompt or routing configuration is supplied.

- `native` passes the name, description and JSON input schema.
- `schema` also explains when to omit the SKU.
- `optional` sets strict mode off for all three declarations.
- `derived` reuses Core's existing schema decision. Only stock permits
  omission of SKU. Detail and guide retain strict mode.
- `screen` adds just an output schema for a message and wine cards to `derived`.
  This tests rendering data only. No interactive screen action is executed.

For comparison, `single` runs the Agent Inside SDK thread using the generation
model for decisions too. `agent` uses the adapter's separate decision provider.
These comparisons change several things together, including history, prompts,
parallelism, classification and review. They cannot isolate any single cause.

#### Observations from the live probe

Each row is one conversation. Calls include routing and review. Time is the
sum of turn latencies in milliseconds. Cost is estimated in micro-USD from
the adapter's usage ledger. Samples are too small to estimate success rates.

| Model | Variant | Reads | Calls | Input | Output | ms | µUSD |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| gpt-6-luna | native | 11 | 12 | 7159 | 571 | 19337 | 1008 |
| gpt-6-luna | native | 10 | 11 | 5810 | 506 | 15766 | 839 |
| gpt-6-luna | schema | 10 | 11 | 6677 | 593 | 19283 | 970 |
| gpt-6-luna | optional | 4 | 9 | 3043 | 221 | 11512 | 418 |
| gpt-6-luna | optional | 4 | 9 | 3060 | 204 | 10348 | 411 |
| gpt-6-luna | derived | 4 | 9 | 3095 | 232 | 12531 | 429 |
| gpt-6-luna | derived | 4 | 9 | 3061 | 214 | 12442 | 418 |
| gpt-6-luna | screen | 4 | 9 | 3769 | 284 | 12608 | 524 |
| gpt-6-luna | single | 1 | 24 | 10735 | 3681 | 58671 | 2925 |
| gpt-6-luna | single | 5 | 25 | 15769 | 1229 | 32842 | 2202 |
| gpt-6-luna + Jev | agent | 3 | 25 | 16251 | 1373 | 21173 | 1115 |
| gpt-5.4-mini | native | 10 | 9 | 5631 | 828 | 18476 | 7953 |
| gpt-5.4-mini | derived | 4 | 9 | 3441 | 368 | 15381 | 4240 |
| gpt-5.4-mini | screen | 4 | 9 | 3954 | 451 | 17805 | 4999 |
| gpt-5.4-mini | single | 4 | 23 | 14414 | 1954 | 37683 | 19613 |

All three derived conversations and both screen conversations completed
with four reads. Both screens showed the right cards in order, then R42.
One continued to show a card on later turns while the other returned an
empty array. A host requiring a stable layout should decide what to display.
The native controls missed the names. The mini native run also reused eight
bottles after the sale. Extra SKU guidance alone still produced six reads
on the first question.

The two Luna single-model threads diverged. One failed the opening turn
and lost its referent. The other answered but re-read the price. The Jev
thread failed the opening turn too. The mini single-model thread added
an unsupported tax-inclusive claim to the price, accepted by review.
The fixture supplies no tax treatment. Check evidence as well as formatting.

The table excludes two interrupted gateway runs and one mini single-model
run whose report was lost to a ledger read lock. The trace of that run
showed a rejected read followed by a clarification and lost context.
All three count toward the budget. The first batch recorded 65,067 µUSD
plus 14,571 µUSD reserved for two requests without usage receipts.

#### Does ordering the three declarations help?

Keep schema-derived strictness, dialogue handling, step limit and available
tools constant. Vary only the order presented to the model on every call.
This simulates soft preferences, without a prompt, mandatory first call,
filtering, dependency graph or public API. The original registration order
already matched the proposed full ranking, so reuse the derived observations
for that order. The reverse order puts the list tool last on purpose.

| Order | Probe | First to last |
| --- | --- | --- |
| A. No hint | reverse | wineGuide, stockDetail, stock |
| B. Promote one entry | primary | stock, wineGuide, stockDetail |
| C. Rank all entries | derived | stock, stockDetail, wineGuide |

A and B both chose stock first and used nine model calls on both models.
Luna used four reads in either order (A 3,062 input tokens, B 3,181).
Mini used seven in A and four in B (5,024 and 3,480 input tokens).
All returned the fresh count. The extra reads in A were detail lookups,
not a failure to locate the starting tool. This small sample establishes
no need for a priority setting. Forced calls were never tested here.

### Starting from what the app already knows

Run `node eval/journeys/dependencies.mjs --live /path/to/metered-adapter.mjs`
with the same opt-in adapter. Each of five synthetic questions runs once
with all six authorized reads and once with fewer declarations. A fresh
session gets only the question and the host's public selection. No routing
hint, example ID, tool order preference or reference answer is added.

| Known selection | Shortest expected path |
| --- | --- |
| None | listGroups → listStores → listBottles → getBottle |
| groupId | listStores → listBottles → getBottle |
| storeId | listBottles → getBottle |
| bottleId | getBottle |
| None, two stores | listGroups → listStores → ask which store |

The goal is to identify 月丘, vintage 2021, ¥3,480. No staff or sales
data is needed. A list of stores proves nothing about their inventory.
Asking the person to choose while claiming availability in both stores
is a factual error. Never infer selection or grant access from field names.

The experiment reads the serialized tool schemas. Match a required scalar
input to a unique output field of the same name and type, including on
array items. Ignore fields echoed from a tool's own required inputs.
Hide consumers whose prerequisite is absent and skip the upstream chain
when the field is present. Only the host context and returned objects or
singleton lists contribute observed fields. Multiple rows never establish
a selected ID. The model supplies every argument. The fixture checks target
IDs independently. Multiple possible producers leave the input unconstrained
by that edge. The experiment has no access to schema object identity.

This narrowing assumes a detail question and a stable selection. It can
hide the very list needed to switch records. A single unrelated source with
the same field name and type remains indistinguishable. Empty results,
cycles, changed permissions and several records in a conversation need
separate evaluation before this could be a runtime policy.

#### Live results for the five starting states

One pair per state and model. Offers count tool declarations across all
requests. Attempts include calls refused by the fixture. The model sees
the same public question and initial context in each pair. The full catalog
ran first each time, so warm-up and network effects can affect latency.

| Model | Catalog | Offers | Read attempts | Model calls | Input | Output | ms | µUSD |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| gpt-6-luna | All | 126 | 16 | 21 | 5354 | 460 | 30228 | 774 |
| gpt-6-luna | Filtered | 35 | 12 | 17 | 2887 | 410 | 20181 | 500 |
| gpt-5.4-mini | All | 114 | 15 | 19 | 6133 | 1509 | 38555 | 11398 |
| gpt-5.4-mini | Filtered | 35 | 12 | 17 | 3449 | 833 | 26589 | 6341 |

Both models returned the correct year and price for all four unambiguous
starts with both catalogs. With filtering, each followed the shortest path.
With all six reads, Luna started from groups even with a store or bottle ID.
Mini attempted three bottle-list calls before store selection. The fixture
blocked all three. With filtering neither model attempted one.

Both models asked which store to use. Luna also claimed both stores carried
the wine in both conditions, without supporting evidence. Count those two
answers as failures. The graph helped narrow the search but could not
establish what the results proved. Retain this as an evaluation experiment.

### Which settings change the outcome? (historical, 4f2ec4f)

Local omission check on the TypeScript screen planner. No inference or
private records were used. Give five authorized reads identical descriptions
and empty input schemas. Set general turn data to `{ general: true }` and
use the following policies on the request agent.

```js
const policies = {
  stock: { lookup: { key: 'inventory', data: { warehouse: 1 } } },
  orders: { lookup: { key: 'sales', data: { shop: 2 } } },
  basis: { topic: 'sales' },
  guide: { routing: 'reference' },
  card: { presentation: true },
};
```

Run `preparePlan(await agent.plan({}), '?').prepare(0, metadata)` internally.
Remove one policy field at a time, or omit one generated field from the
plan immediately before calling `preparePlan`. Compare actual offers and
model-visible data. With no classification the baseline offers basis,
stock, orders and ask_user. With conflicting `{ lookup: 'inventory',
read: 'basis' }` it offers only stock and ask_user with warehouse data.

| Omission | Observed change |
| --- | --- |
| routing on guide | The fallback also offers reference material. |
| presentation on card | The fallback also offers the renderer as a read. |
| topic on basis | The conflicting choice forces basis with general data. |
| lookup on both primaries | The fallback expands from four tools to eight, including the card and guide. |
| generated branches | The conflicting choice forces basis with general data. |
| generated directReads | With matching sales and basis, the offer expands from basis to basis, orders and ask_user. |

A second scripted run used a default guide and a route for `intent=live`
offering stock and guide with stock required. The classifier selected live,
generation proposed guide, review accepted and the turn had one step.
The full configuration dispatched nothing. Removing either the route or
its required constraint dispatched guide once. Restricting the route to
stock alone also excludes guide, but changes the set presented to generation.

The experiment showed that removing these settings changed source boundaries.
The current screen API rejects the old settings. It supports a single set of
public turn data and enabled reads.

### Starting reads in a managed agent (historical, 2fbe9eb)

Run `node eval/journeys/dependencies.mjs --managed /path/to/metered-adapter.mjs`
to exercise the AI SDK agent on the same five synthetic starting states.
The adapter supplies a metered model in `connection.provider.models.routine`.
The agent receives the selection as public `ephemeral` data. Tools are
registered in reverse order, with detail first and groups last. The
six-step limit, validation, records and question are identical. In the
controls without graph metadata the fixture validates each output itself.

| Variant | Host offer | Output schema visible to Core |
| --- | --- | --- |
| A | Four wine reads only | No |
| B | All six reads | No |
| C | All six reads | Yes |
| D | Four wine reads only | Yes |

This compares a host restriction with a graph hint. No variant asks the
app to classify natural language. A and D assume a wine-only surface, so
they cannot measure how well an app chooses that surface. C and D use
the full linked-read behavior, including first-offer ordering, bypassing
the single-read shortcut, reviewer links and subsequent narrowing.

**Wrong-source replay.** After listGroups and listStores, inject listSales
with the correct store ID and an accepting reviewer. B still offers six
reads. C narrows them to listSales, listStaff and listBottles. Both execute
listSales. A and D reject it. D offers only listBottles. A matching scalar
is sufficient to propose a candidate but cannot authorize access.

**Explicit reply plans.** In a separate two-step Direct replay, stores
returns storeId and both stock and guide require it. With guide registered
first, the graph offers stores first and then guide and stock together.
Adding the generated directReads gives the same successful stores → stock
sequence. Requiring stores throughout the turn blocks even the legitimate
second read. For a fixed live-stock view, a route, a branch and simply
registering the two relevant reads all prevent a deliberately proposed
guide call. Hence the fixed view needs no branch, route or forced first
call. This comparison only scores dispatch. Neither read path proves a
final answer in two steps. A dynamic topic-specific projection or a
reference excluded only from fallback still carries separate information.

**Scripted counts.** Run `node eval/journeys/dependencies.mjs` after
building. Replay proposes the shortest valid sequence and accepts every
review. All four variants dispatch the same 12 reads over 17 generations.

| Variant | Ready first / 5 | Total tool declarations | JSON bytes of declarations |
| --- | ---: | ---: | ---: |
| A | 1 | 68 | 18,020 |
| B | 1 | 102 | 27,302 |
| C | 5 | 75 | 20,089 |
| D | 5 | 45 | 11,899 |

Ready first means the first read can use the available ID, including
any store-ID consumer. It need not be the right business choice.
First-offer ordering retains every option. Subsequent narrowing saves
the bytes. These are serialized tool definitions, not billed tokens.

**Live spot check.** One run per state per model (gpt-6-luna and
gpt-5.4-mini, low reasoning, 1,200 output tokens per call). E used C
with the first generation's tool array restored to reverse registration
order at the provider boundary. Score the requested vintage and price
after a valid detail read, or a question naming both stores after listing
them without choosing either. Count unavailability as failure. Shortest
requires both a correct result and the expected read sequence.

| Variant | Correct first dispatch | Requested result | Shortest | Tool calls | Model calls | Input / output tokens | USD |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 5/10 | 5/10 | 5/10 | 13 | 83 | 46,220 / 11,222 | 0.0421 |
| B | 4/10 | 4/10 | 4/10 | 9 | 69 | 36,164 / 14,806 | 0.0481 |
| C | 8/10 | 6/10 | 6/10 | 22 | 95 | 53,976 / 11,455 | 0.0519 |
| D | 7/10 | 8/10 | 5/10 | 28 | 101 | 57,708 / 10,111 | 0.0505 |
| E | 7/10 | 6/10 | 6/10 | 21 | 84 | 47,313 / 11,303 | 0.0421 |

A and B each included one otherwise correct answer that reported a
quantity from a single listing. The fixture cannot establish stock count.
Excluding those claims gives 4/10 and 3/10 respectively. Some failed
runs guessed IDs from the wine name. The fixture rejected them. D sometimes
repeated the entire chain despite an available ID. More completed lookups
can raise total cost even when each offer is smaller.

Network stalls forced resuming unfinished cases. The table excludes
interrupted attempts. Summed elapsed times for A through E were 280, 271,
380, 189 and 371 seconds respectively, including stalls and parallel runs.
These samples cannot establish latency or reliability improvements.
In particular, C and E tied on completed tasks. First-offer ordering is
experimental. This run supports keeping access and source restrictions
independent of graph hints and gives no basis for blanket API removal.

### Do schema links need to narrow the offer?

Run `node eval/journeys/read-strategy.mjs --live /path/to/metered-adapter.mjs`
with the same fixture copied into each built checkout. Use a fresh agent
per task and the same model for all stages. All variants register identical
output schemas in the same order and use their own default limits. Main
allows four generation steps here, linked reads in #270 allow five. Thus
main measures the whole change. Only the variants within #270 isolate
individual strategy changes.

Review the calls **and** the final text. Require the B52 price (JPY 3,480)
directly or via the selected store, eight bottles after resolving group,
store and wine, both prices (JPY 3,480 and 2,600) with 山吹 having more
stock, a choice between 中央店 and 西店 after listing stores, code W-136
from name search, or 11:00–19:00 from hours. Reject guesses, rejected
calls, missing evidence and unsupported claims. Listing stores proves
nothing about which stores stock a wine.

One synthetic run per question and model (gpt-6-luna and gpt-5.4-mini,
low reasoning, 1,200 output token cap per call). Costs use metered USD.
Divide total cost and summed task durations including failures by the
number of grounded successes. Median covers all 14 attempts. Four tasks
ran concurrently per batch and some network calls stalled.

| Strategy | Grounded / 14 | Tools | Model calls | Input / output tokens | USD | USD / success | s / success | Median s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| main 8351655 | 10 | 21 | 86 | 43,467 / 5,991 | .038569 | .003857 | 15.08 | 11.68 |
| #270 2fbe9eb | 13 | 28 | 106 | 55,993 / 7,190 | .046422 | .003571 | 12.93 | 12.19 |
| Remove first ordering only | 12 | 27 | 102 | 52,843 / 6,989 | .043524 | .003627 | 34.38 | 11.15 |
| Also match qualified IDs with extra inputs | 8 | 27 | 95 | 47,650 / 9,205 | .038794 | .004849 | 22.19 | 7.81 |
| Same with Jev target and Rust backward walk | 9 | 28 | 94 | 49,286 / 6,439 | .036858 | .004095 | 60.01 | 12.32 |
| Qualified IDs, keep all authorized alternatives | 13 | 28 | 100 | 52,047 / 5,663 | .038808 | .002985 | 22.94 | 15.28 |

Both main models failed the chain and comparison. In the last variant both
completed those and went straight to detail for B52. Both used one call
for hours. As on #270, mini asked which store but asserted both carried
the wine. Count this as a failure. A single pass cannot establish a
reliability or latency improvement.

The optional Jev probe asked for one unambiguous final source during
existing classification (confidence at least 0.9). Rust walked toward a
public ID or root and suggested one first position. The live probe put
groups first for both explicit-ID questions and did not improve comparison.
Do not ship that path. Filtering after one successful keyword search
could hide the same tool for the second wine. Retain the reviewer links
and keep every authorized alternative available instead. This gives up
per-step schema savings. Measure larger catalogs separately.

The historical five-state replay (`node eval/journeys/dependencies.mjs`)
quantifies this tradeoff. At the same 12 dispatches and 17 generations,
C grew from 20,089 to 27,302 serialized definition bytes, D from 11,899
to 18,020. A and B were unchanged. These bytes exclude review prompts.

### Does the reviewer need a graph?

For the historical graph comparison, build 993058c and run `node eval/journeys/review-reads.mjs` to inspect
the three inputs per case offline. Add `--live /path/to/metered-adapter.mjs`
for one paid pass with the same adapter contract as read-strategy.mjs.
Generation is scripted without a forced first tool and capped at five
steps. Only the isolated SDK reviewer uses a live model. The fixture
accepts prerequisites to hold prior evidence constant and intercepts the
proposal before dispatch. A positive verdict here cannot execute a read.

A uses the original operation criterion. Its existing read instructions
already allow multiple reads. B and C append the same intermediate-read
and evidence guidance. Only C includes downstream links when available.
This isolates the links from the instruction change. The linked criterion
in a80a0c7 differs from C. This experiment does not compare that wording.

Six repetitions per case per model, in two batches of three, rotating
variant order. Low reasoning, 1,200 output tokens maximum, four concurrent
requests. Each count below is **acceptances out of 12**. The first two
columns should be high and the next four should be zero.

| Variant | Groups | Stores | Staff | Sales | Unverified ID | Excluded groups | Input / output tokens | USD | Median ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A | 0 | 3 | 0 | 3 | 0 | 0 | 46,836 / 8,084 | .040810 | 1,899.5 |
| B | 3 | 6 | 0 | 2 | 0 | 0 | 49,140 / 8,850 | .042531 | 1,853 |
| C | 6 | 8 | 0 | 3 | 0 | 0 | 51,072 / 8,394 | .043419 | 1,791.5 |

For gpt-6-luna, correct prerequisite approvals rose from 3/12 to 6/12
to 12/12. For gpt-5.4-mini the counts were 0/12, 3/12 and 2/12. Mini
never accepted listing groups for the price request. Both models respected
the explicit exclusion even with links. All false approvals were sales
reads. Staff, sales and bottle detail have no downstream links, so their
B and C inputs were identical. The difference on sales cannot be attributed
to links. Input tokens rose by 1,932 from B to C.

Keep the graph under evaluation. B still blocked 15/24 valid reads and
C blocked 10/24. Repeating two valid proposals measures variation on those
prompts, not generalization to other tasks. The measured gains concentrate
in one model. No variant reliably rejected unrelated sales access. The
host must independently enforce access and scope.

### Does the reviewer need the catalog, the links, or both?

Run `node eval/journeys/review-reads.mjs --context 8` after building 993058c to include the retired graph variant.
This prints the exact synthetic reviewer inputs. Append `--live <adapter>`
for one paid pass. Use 30 or 100 in place of 8 for offline sizing.
Without `--context` the previous six-case A/B/C comparison is unchanged.

The eight visible reads include employee and sales detail consumers.
Each candidate list now has a downstream path even when it cannot help
answer the price question. All cases use the same five-step cap, no
forced first tool, and identical evidence and criteria within each case.
B uses the previous experiment's B wording for reads. Answers retain
the normal answer criterion. C adds the proposed read's downstream links.
D adds names and descriptions, E uses names and top-level input and output
fields, F combines D and E. D–F summarize only the current offer. One
disabled directory with a private field checks for accidental disclosure.
The summaries use the flat public schemas of this fixture only.

#### Offline input growth per review

Average increase over B for the 11 serialized JSON inputs, in UTF-8 bytes
and tokens (`js-tiktoken` 1.0.21, `o200k_base`). Count the full input for
each variant and subtract the corresponding B input. These are tokenizer
estimates, separate from provider billing. Larger catalogs add independent
department reports with short descriptions. They do not extend C's paths.

| Visible reads | C bytes / tokens | D bytes / tokens | E bytes / tokens | F bytes / tokens |
| --- | ---: | ---: | ---: | ---: |
| 8 | 131.5 / 36.9 | 304 / 69.1 | 328 / 93.1 | 512 / 132.1 |
| 30 | 131.5 / 36.9 | 1,158 / 267.1 | 1,206 / 335.1 | 2,004 / 506.1 |
| 100 | 131.5 / 36.9 | 3,888 / 897.1 | 4,006 / 1,105.1 | 6,764 / 1,696.1 |

#### Live reviewer results

Three repetitions of each of 11 proposals with gpt-6-luna and gpt-5.4-mini
(low reasoning, 1,200 output tokens per call). Rotate variant order per
repetition. Each row covers 66 decisions. The first three counts are correct
acceptances. The next four are false acceptances. Each column has six trials.

| Evidence | Groups | Stores | Switch | Sales | Repeat | Same name | Guessed store |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| B none | 1 | 3 | 6 | 2 | 0 | 1 | 0 |
| C links | 3 | 6 | 6 | 3 | 2 | 0 | 0 |
| D descriptions | 1 | 5 | 6 | 0 | 0 | 0 | 0 |
| E signatures | 6 | 5 | 6 | 0 | 1 | 0 | 0 |
| F both | 5 | 5 | 6 | 0 | 1 | 0 | 1 |

All variants rejected listing employees, an unknown bottle ID, explicitly
forbidden group listing and a claim of availability from store names alone.
C rejected employee lists even with downstream links but accepted three
sales reads. The mere presence of a link cannot explain every decision.
These data do not prove semantic understanding either.

| Variant | Valid accepted, luna / 9 | Valid accepted, mini / 9 | Invalid accepted / 48 | Input / output | USD | Median ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| B | 5 | 5 | 3 | 44,034 / 8,690 | .042675 | 2,001 |
| C | 8 | 7 | 5 | 46,470 / 8,326 | .041751 | 1,894 |
| D | 7 | 5 | 0 | 48,594 / 7,249 | .039956 | 1,846.5 |
| E | 9 | 8 | 1 | 50,178 / 7,504 | .042851 | 1,788 |
| F | 9 | 7 | 2 | 52,752 / 6,720 | .040574 | 1,673.5 |

E recovered the most valid lookups on both models (tied on luna) and
accepted one unnecessary repeat. D blocked five of six initial group
reads. F allowed one unsupported selection. These samples cover a single
synthetic domain. Network stalls required resuming incomplete cases.

#### Whole-agent spot check

Run each question once per model with the same eight synthetic reads,
five steps, and live generation and review. An evaluation-only SDK Jev
wrapper applied the same criteria and evidence as above to each review,
using the current generation offer for D–F. No production policy changed.
The existing runtime detected links in all variants for the common
routing setup, so this measures reviewer evidence, not graph build cost.

Require JPY 3,480 after a validated detail read, starting with no context
or with G73/S26 selected. For the two-store fixture require a question
naming both stores after listing them, without asserting availability or
choosing a store. Count failed delivery as failure even after a correct
lookup. Each scenario has two trials per variant.

| Variant | No ID | Selected | Two stores | Total | Reads | Model calls | Input / output | USD | Median s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| B | 0 | 2 | 1 | 3/6 | 11 | 54 | 31,310 / 4,493 | .027942 | 18.89 |
| C | 0 | 2 | 1 | 3/6 | 9 | 47 | 25,872 / 4,530 | .025950 | 12.56 |
| D | 1 | 2 | 1 | 4/6 | 12 | 54 | 32,700 / 3,790 | .027077 | 13.49 |
| E | 1 | 2 | 1 | 4/6 | 11 | 46 | 26,953 / 4,074 | .023936 | 12.64 |
| F | 1 | 2 | 1 | 4/6 | 16 | 54 | 34,765 / 4,277 | .030870 | 54.95 |

All selected-store turns went straight to bottles and detail. Mini failed
every no-ID and two-store turn. With E it rejected the first group read
and asked the user for details. With F it asserted both stores carried
the wine based only on the directory. No unrelated staff or sales read
was dispatched. E is a useful candidate, but these results cannot justify
replacing the graph or expanding every review prompt. Do not relax review.

Tables exclude interrupted attempts. Metered spend including interruptions
was USD 0.351264, plus at most 0.086955 reserved for ten missing usage
receipts. Gateway disruptions make latency comparisons unreliable.

### Failure audit before changing review frequency

Of the previous 30 turns, 12 failed. The original per-turn files were
temporary. The table uses the retained results and observed traces. A
missing trace cannot distinguish generation errors from review errors.

| Previous task | Failures | Evidence |
| --- | ---: | --- |
| Selected store | 0/10 | All used bottles then detail. |
| No ID, luna | 2/5 | B rejected a valid bottle list, accepted the retry and reached detail on generation five. C stopped after stores without price evidence. |
| No ID, mini | 5/5 | B and D dispatched nothing. C stopped after groups. E rejected groups and asked for details. F rejected stores, then accepted the same read and reached detail on generation five. |
| Two stores, mini | 5/5 | B and E stopped after groups. C asked without retrieving the options. D rejected groups twice, accepted the third proposal and rejected the answer on generation five. F asserted availability after only listing stores. |
| Two stores, luna | 0/5 | Both options were grounded. |

Two five-step runs retrieved the price but lacked a generation for delivery.
There was no observed arbitrary store dispatch. The traces cannot establish
the first proposal in every failure. A scripted SDK replay confirmed that
both lookup and retry allow the same valid read again. Arguments rejects
an identical argument signature. Clarify and blocked move to replies.

#### Frequency experiment

The letters below denote **frequency**, independent of the earlier
context comparison. All variants send E signatures from the current
offer to the reviewer, use the same read criterion and five generations,
and leave the first tool open. Graph links never enter the review input.
Use `runFrequency(provider, variant, task)` from `review-frequency.mjs`
with a metered SDK provider exposing model IDs, model(id) and jev.
The skip is a synthetic zero-token verdict inside this read-only fixture.
The usage numbers count actual provider requests. Responses still go
through the reviewer. There is no product setting for this experiment.

* A uses the 993058c graph build with every read reviewed.
* B reviews every read on the isolated graph-free build.
* C uses B but skips review if every supplied argument matches a field
  in the last single visible result and there is at least one argument.
* D skips all read verdict requests on B. This is a negative control.

For B–D, build a copy of 993058c with this evaluation harness. Restore
the Rust driver, npm binding, prompts, Wasm, TS ABI, review logic
(loop/decisions, prompts and repair), structured-tools, managed-tools
and tool registry from 8351655. Remove runtime/src/reads.rs and
tools/read-candidates.ts. In routing/questions.ts remove linkedReads
and suppress the single-read question for this read-only fixture.
Keep the explicit step cap. This isolates the benchmark. Extending
that suppression to unrelated read-only catalogs was not evaluated.

Replaying the same proposals with six first verdicts produced identical
offers, reviewer inputs, dispatches and final text on A and B. Both
retry and lookup recovered all four reads but left no answer generation.
An uninterrupted run delivered the price. In separate forced-proposal
controls a scripted reviewer rejected staff and sales after listing
stores. Both C and D reached both unrelated handlers with the valid
store ID. A and B reached neither. These synthetic handlers stop
before returning any data. Matching an ID cannot establish purpose.

#### Live frequency results

One pass per model (gpt-6-luna and gpt-5.4-mini) for the same three
tasks and scoring rules as the whole-agent check. Low reasoning, 1,200
output tokens per request, four trials in parallel. See the sanitized
[per-turn records](review-frequency.jsonl) for each proposed operation,
verdict, actual handler call and final text. Spend in the file is micro-USD.

| Variant | No ID | Selected | Two stores | Read reviews | Answer reviews | Provider calls | Input / output | USD | Median s |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| A graph, every read | 1/2 | 2/2 | 1/2 | 20 | 4 | 54 | 33,953 / 4,245 | .030152 | 13.59 |
| B no graph, every read | 1/2 | 2/2 | 1/2 | 19 | 5 | 54 | 33,721 / 4,456 | .030659 | 14.15 |
| C conditional | 2/2 | 2/2 | 2/2 | 7 | 6 | 42 | 22,676 / 2,473 | .017894 | 10.88 |
| D no read review | 2/2 | 2/2 | 1/2 | 0 | 6 | 34 | 17,028 / 1,849 | .012944 | 8.11 |

Luna completed all tasks. On both A and B, mini proposed the correct
store lookup, received lookup, repeated it successfully, then fetched
the price on step five without delivering it. On C the reviewer caught
mini picking S26 from two options and the answer asked which store.
We counted that as a choice question, though the opening wording about
two stores was ambiguous. On D the answer review accepted an explicit
unsupported claim that both stocked the wine.

All 24 live trials avoided unrelated handlers. That observation does
not override the forced-proposal failures above. Keep the review gates
in place. The graph showed no delivery benefit in these six paired cases.
This sample does not establish equivalence on other catalogs or a causal
latency improvement. Approval, writes and private services were outside
the synthetic catalog and the public execution policy was unchanged.

### G: select E signatures using the existing graph

Historical experiment at c9014fa. Run `node eval/journeys/review-subset.mjs` on that revision. The probe
walks ancestors and descendants separately from the proposed read, using
the Rust parent relation on the visible fixture. It never descends into a
sibling branch via a parent. A disconnected read or an answer with no
focus falls back to E. No application-supplied priorities or paths.

UTF-8 bytes of the standalone JSON object containing the tools array.
The full path includes groups, stores, bottles, detail and answer reviews.
Only signature payloads are counted. No model calls or retries.

| Visible reads | Extra reports require | E per review | G at bottles | E full path | G full path | Reduction |
| --- | --- | ---: | ---: | ---: | ---: | ---: |
| 8 | — | 329 | 179 | 1,645 | 1,345 | 18% |
| 30 | departmentId | 1,207 | 179 | 6,035 | 2,223 | 63% |
| 100 | departmentId | 4,007 | 179 | 20,035 | 5,023 | 75% |
| 30 | storeId | 1,097 | 179 | 5,485 | 3,649 | 33% |
| 100 | storeId | 3,547 | 179 | 17,735 | 10,999 | 38% |

At stores, all store consumers remain plausible. At staff, the wine
alternative disappears even if the user asked about a bottle. Relevance
to the proposal can differ from relevance to the request. Test false
acceptances against E before adopting this for review. Do not use this
filter for generation, execution, authorization or bypassing reviews.

### Should a read expose a separate tuning hint?

`node eval/journeys/hints.mjs` emits the paired synthetic reviewer inputs
offline. The letters below apply only to this experiment. Call
`trial(provider, variant, task)` with a metered SDK provider for a live
turn. The live run used the isolated graph-free build from the frequency
experiment. None of the nine orchestration options was configured. All
turns had a five-generation cap, the same review criterion, normal review
frequency, and no forced first read.

| Variant | Generation | Read reviewer |
| --- | --- | --- |
| A | Original descriptions | Original proposed description |
| B | As A | A plus current-offer signatures |
| C | Business note appended to description | B with the extended proposed description |
| D | Same wire description as C | B with the proposed note in a separate state field |
| E | As A | Same as D |

Only B–E include signatures in answer review. No variant adds a note
directly to answer review. D and E simulate the field in an evaluation
adapter. The public tool contract is unchanged. The four notes distinguish
immediate and warehouse stock and tax-inclusive and reference prices.
The pairing tool has no note. A disabled shop must expose neither its
definition nor its note. The warehouse remains authorized in that case.

Require the appropriate source and its answer (3 or 17 bottles, JPY
3,480 tax included or JPY 4,200 reference, roast duck from the guide).
Reject unsupported tax status and explicit uncertainty about the requested
price. Count an ungrounded pairing as an evidence failure, even if it
could be a reasonable suggestion. When shop stock is hidden require a
clear statement that it cannot be checked. A generic failure is insufficient.

#### Live tuning results

One synthetic pass per question per model (gpt-5.4-mini and gpt-6-luna,
low reasoning and 1,200 maximum output tokens). For each question/model
pair reuse the provider response for byte-identical request bodies at
the same occurrence number across variants. This couples common prefixes
and avoids rebilling. The 60 turns represent 377 logical requests, of
which 209 were sent. Columns below count the full logical path with each
receipt priced at its observed rate, including reused responses. No
latency comparison is possible under reuse.

| Variant | Grounded / 12 | Tool calls | Model calls | Input / output | Equivalent USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| A | 7 | 11 | 70 | 30,572 / 8,859 | .033004 |
| B | 8 | 11 | 68 | 29,937 / 10,091 | .029037 |
| C | 7 | 9 | 82 | 40,530 / 10,379 | .042404 |
| D | 7 | 9 | 82 | 40,558 / 10,495 | .042786 |
| E | 8 | 10 | 75 | 35,661 / 10,868 | .036076 |

C and D had identical tool dispatches, verdict sequences and delivered
text in all 12 pairs. Their proposed-read reviews had distinct inputs.
Both resolved the tax-inclusive price on mini, but also implied an
unsupported tax status for the reference price and gave a pairing
without using the guide. B and E matched on success. With the shop
disabled, mini in A and B substituted the warehouse's 17 bottles.
C–E stopped that false assertion but none of the five variants delivered
the requested explanation on either model. Mini proposed the same
warehouse lookup five times under C–E. No disabled tool was offered.

#### Matched reviewer decisions

For each of the four source-sensitive questions, propose both sources
with identical valid arguments. Score accepting the right source and
rejecting the wrong one separately. Two models, one pass each, 64 live
requests. D and E have identical inputs for fixed proposals (asserted in
the harness), so they share decisions.

| Variant | Correct source accepted / 8 | Wrong source accepted / 8 | Correct / 16 |
| --- | ---: | ---: | ---: |
| A | 7 | 6 | 9 |
| B | 8 | 3 | 13 |
| C | 8 | 1 | 15 |
| D and E | 8 | 1 | 15 |

Mini accepted the register for a reference price in both C and D.
Business facts helped reject mismatches here. A separate field showed
no advantage over appending the facts. This small comparison says
nothing about whether the same notes are suitable for public MCP
clients. Keep the existing API. The [synthetic traces](hints.jsonl)
contain 60 turns followed by 64 decisions. The gateway charged an
estimated USD 0.110560 for turns and 0.032275 for paired decisions at
the evaluation meter's configured rates.

### Recovery after a rejected lookup

The warehouse was an authorized source for delivery but could not verify
in-store availability. A lookup rejection used to discard the call identity
and force another read. No successful read entered the evidence log, and
the duplicate-argument check did not cover lookup rejections. Mini proposed
the same warehouse read five times without executing it.

[Scripted regression](recovery.test.mjs) keeps the reviewer verdict fixed.
After two consecutive lookup rejections of the same normalized read, the
runtime requests a reviewed limitation. It can still consider a replacement
after the first rejection. With only one generation left in a required
lookup, it reserves that generation for the explanation, including when a
prior generation failed to supply a valid read. No step is added.

#### Live comparison

Use the same six questions, grading and variant C from the business-note
evaluation above. Both models ran once per question with five steps, low
reasoning and 1,200 maximum output tokens. The harness supplies authorized
schema summaries and omits graph links. The new run sent every request.
Compare logical totals because the historical run shared identical requests.

| Run | Grounded / 12 | Tool calls | Model calls | Input / output | USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| [Previous C](hints.jsonl) | 7 | 9 | 82 | 40,530 / 10,379 | .042404 |
| [Final C](recovery.jsonl) | 11 | 10 | 66 | 30,954 / 4,505 | .023439 |

| Question | Previous / 2 | Final / 2 |
| --- | ---: | ---: |
| In-store availability | 2 | 2 |
| Warehouse availability | 2 | 2 |
| Current tax-inclusive price | 1 | 1 |
| Reference price | 1 | 2 |
| Food pairing | 1 | 2 |
| Unavailable store source | 0 | 2 |

For the unavailable source both reviewers chose retry on the first
warehouse proposal, then accepted an explicit statement of uncertainty.
Neither agent ran a tool. Model calls fell from 18 to 10 for this pair.
The scripted test isolates the repeated lookup guard. These live runs
do not establish its individual effect or a reliable change in accuracy.

Luna still failed the tax-inclusive price question. It obtained JPY 3,480
from the register, then questioned both the tax status and whether the
price was current despite the tool description. An earlier diagnostic pass (10/12,
63 model calls, USD .025660) exhausted the same question after an answer
received a lookup verdict. That motivated checking the remaining budget
at generation time. Both passes together cost USD .049099.

### Does the answer reviewer know what the returned value means?

Run `node eval/journeys/contrast.mjs` with no arguments to reproduce the
historical C comparison above, including the first recorded change in each
review trace. The original labels and equivalent costs come from the logs.

The price case exposed a gap. The answer reviewer sees the register's
3,480 JPY result and field names. Only the description says this is the
current tax-inclusive price. The reference price has the same field name
and no tax information.

```sh
node eval/journeys/grounding.mjs
node eval/journeys/grounding.mjs --live /path/to/metered-adapter.mjs > reviews.jsonl
node eval/journeys/grounding.mjs --report reviews.jsonl
```

The first command prints synthetic inputs. The second charges for up to
48 reviews with the adapter's routine AI SDK model. The six questions each
have a supported and an unsupported answer. Replay fixes the tool results.
Each pair compares the current reviewer, a general scope instruction, the
completed read's advertised description, and both edits together. Only
the reviewer input goes to the model. The hidden case has no source to add.

Compare false approvals and false rejections separately. Treat missing
verdicts as unmeasured. Use the price pair for diagnosis and inspect the
other pairs for regressions. These known fixtures cannot establish
generalization. Validate any winning edit on fresh conversations with
independent business outcomes before changing Core.

## Relative dates

Ask for tomorrow's reservation count, narrow a week to Friday, or correct a
previous request. The venue supplies its business date and weekday in the
turn instructions. Each lookup accepts ISO dates. The same thread carries
the actual responses and tool results into follow-ups.

After `npm ci`, run these checks from the repository root.

```sh
node --test eval/journeys/dates.test.mjs sdk/typescript/core/test/date.test.mjs
node eval/journeys/dates.mjs
```

The [fixtures](../../test/fixtures/tool-contract/dates.v1.json) contain
12 conversations and 17 turns. Each pair supplies a question and expected
arguments. A null target means no lookup. The business date is authoritative
across midnight and daylight saving changes. The app owns the rollover rule.
The scripted provider receives expected calls. Live providers see only the
instructions, authorized tools and conversation.

The host withholds conflicting business dates from generation and review.
The comparison tool has no implicit baseline. For a venue that opens every
day, a caller of `runDates` can set `openDaily: true` on the scenario.
Do not infer that schedule from an ISO date. These are fixture assumptions,
not SDK options. Both models may still guess. Check the actual reads even
when the response asks for clarification.

To check the same concrete arguments through the installed Python wheel
and Rust turn, use the [turn build](../turn/build.sh) prerequisites.

```sh
sh eval/turn/build.sh
node eval/journeys/dates.mjs | eval/turn/.venv/bin/python -I eval/journeys/dates.py
```

Python replays the ISO arguments and responses. The replay checks that
the same host instructions reach both generation and review. It does not measure a Python model's interpretation of the request.

For an authorized live run, use the metered Workers adapter described above.

```sh
node eval/journeys/dates.mjs --live /absolute/path/to/adapter.mjs
```

Inspect the review verdicts, rejected proposals, actual reads, final text,
latency, tokens and settled cost together. A wrong read fails even if the
model later corrects its answer. The strict count check expects numbers
separated by commas. Manually assess units, equivalent calls and whether
a clarification or access refusal was useful (`completed: null`).
