# Compare routing strategies

The default agent reviews operations before dispatch. Ordinary answers,
clarifications and limitations complete locally. The SDK, Workers, Wasm and
Python replays use that same policy. For the historical answer-review
comparison, run the old commands in a separate checkout of
[fae175c3](https://github.com/rdlabo-dev/agent-inside/tree/fae175c3).
Compare matching fixtures only. Mode names alone do not identify the policy.

Does changing the model route help people finish a task? Compare recorded
turns here, then [follow a booking across turns](journeys/README.md).
See how [the source of a booking ID](turn/intent-sources.md) affects retries.

Run these commands from the repository root with Node.js 22. Install dependencies with `npm ci` the first time.

```sh
npm run verify
npm run --silent eval > /tmp/assistant-replay.json
node -p "require('/tmp/assistant-replay.json').summary"
```

`verify` checks types, builds the packages, runs the runtime and grading tests, and replays the comparison.
The second command saves just the evaluation report as JSON. Neither command needs a model API key.

Reports marked `source: scripted-replay` use scripts derived from the expected answers and synthetic prices.
Use them to catch regressions in tool execution, repeated reviews and aggregation. Only live runs can measure model accuracy and cost.
The script deliberately assigns larger inputs to the routine model to exercise the accounting code.
It checks which model ran and reports accuracy, cost and latency together for each strategy.

The [user journey plan](user-journeys.md) covers goals spanning multiple
requests and entry points. Keep these checks separate from the routing comparison.

## Offline coverage

`npm run verify` runs the checks below. Use A01 through A10 to locate a failure. The comparison still has 12 questions.
The [replay script](replay.mjs) builds answers from lookup results. Live routing comparisons never load it.

| ID | Expected behavior | Test |
| --- | --- | --- |
| A01 | Both the active and cancelled reservation counts have supporting evidence. | [N005](cases.mjs) |
| A02 | The next lookup uses the corrected date. | [Provider](../sdk/typescript/core/test/provider.test.mjs) |
| A03 | New information during review invalidates the old proposal. | [Provider](../sdk/typescript/core/test/provider.test.mjs) |
| A04 | A request to check again triggers a fresh read of the same record. | [Provider](../sdk/typescript/core/test/provider.test.mjs) |
| A05 | The reviewer rejects a guest count lookup before dispatch. Only the reservation count is fetched. | [Grading](grade.test.mjs) |
| A06 | A false model claim cannot overwrite the outcome of a write. | [Grading](grade.test.mjs) |
| A07 | An old approval cannot authorize a new request. | [Durability](../sdk/typescript/core/test/durable.test.mjs) |
| A08 | Cancellation reaches an active read and the observer records completion once. | [Execution](../sdk/typescript/core/test/execution.test.mjs) |
| A09 | When the date or week is unclear, ask only for the missing detail and skip lookups. | [E001 through E004](cases.mjs) and [grading](grade.test.mjs) |
| A10 | Completed reads remain traceable after a step or token limit stops the turn. | [Grading](grade.test.mjs) |

Run `node --test eval/grade.test.mjs` to exercise A05, A06 and A10 through both AI SDK and Workers.

In A06, another generation after a successful reservation would claim that the reservation failed.
The scripted reviewer would accept that claim. The test checks that generation and review stop when the write succeeds.
The host supplies the receipt through `reply(result)`. If the callback is missing or throws, the agent returns
`Action completed.` The test also checks that the write runs once and private values stay out of the reply and trace.

Unapproved actions and proposals explicitly say that no action was taken. A read result or a provider reporting
completion cannot establish that the host performed a write. When the caller requests structured output and the
receipt cannot supply it, the agent retains the completed write in the trace and returns `exhausted` (HTTP 422).

A10 runs the same two lookups with different limits. Two steps stop the turn before the answer.
Three steps allow an answer unless the token budget runs out. The host log supplies the values,
and the trace identifies each lookup and its completion status.

## Compare with AI SDK

From the repository root after `npm ci`, run the same 12 read-only tasks
with AI SDK's `generateText` and with Agent Inside using AI SDK.

```sh
node eval/compare.mjs --compare-sdk > /tmp/booking.json
node -p "require('/tmp/booking.json').summary"
```

Both use the same ledger functions, schemas, task instructions, questions,
generation model and grader. The order alternates by question. Each turn
allows five steps, a 12,000-token budget checked between steps and 60 seconds.
Agent Inside adds its own prompts, tool handling, classification and review.

In the scripted replay both paths made 21 generation calls. Agent Inside
also made 12 classification and 21 review calls. The script supplies the
correct proposals and accepts every review. These counts illustrate the
work per task. Replay timings, tokens and scores cannot predict live performance.

For a **paid run**, set `OPENROUTER_API_KEY` and `MODEL_REASONING`, then add
`--live` to the first command before redirecting output. This sends 24 turns
of synthetic data to OpenRouter. Compare `completion`, `toolAccuracy` and
`extraCalls` alongside `modelCalls`, `tokens`, `p50ms`, `p95ms` and `costPerSuccess`.
Model calls count generation and decision attempts at the provider interface.
This comparison uses reported prices only. Missing costs stay `null`.
With 12 turns per path, p95 is the slowest turn. Repeat before drawing conclusions.

This compares two complete read loops. To isolate [the effect of review](#compare-runs-with-and-without-review)
or [check writes and recovery](journeys/README.md), use the separate suites below.

## Measure harness and review impact

After building the SDK, run the same 12 read tasks across three paths in Promptfoo.
This uses scripted replay even when provider credentials are present. No model account is required.

```sh
npx --yes promptfoo@0.128.0 eval -c eval/promptfooconfig.mjs --no-cache
npx --yes promptfoo@0.128.0 view
```

- `sdk` runs the native AI SDK loop.
- `agent` keeps classification and initial read selection, locally accepting operation review requests.
- `agent-reviewed` uses the SDK default. Only operations are reviewed in these short, text-only turns.

Each provider runs one turn per question. The shared grader checks the answer and
the reads that support it. Promptfoo counts provider requests. Inspect response
metadata for model calls (`modelCalls`), tool evidence (`calls`) and reviews.
Replay tokens are synthetic.

For paired metrics and rotated execution order, save a report with the CLI.
It uses the same turn runner and grader.

```sh
node eval/compare.mjs --compare-harness > /tmp/harness.json
node eval/report.mjs /tmp/harness.json
```

Each `impact` entry pairs the same question and trial across modes. Following
[Reinforced Agent](https://arxiv.org/abs/2604.27233), helpfulness counts
improvements among failures of the starting mode. Harmfulness counts
regressions among its successes. A missing denominator gives `null` (—).
Only net percentage points use all pairs. The JSON keeps the improved and
regressed IDs for trace inspection. Calls, tokens and cost are signed differences
including unsuccessful turns. Unknown costs stay null. Extra tokens per net
success are defined only for a positive net gain. Compare `agent` to
`agent-reviewed` to measure pre-dispatch review. Compare `reviewRequests` with
`seen.tool`, `seen.answer` and `seen.handoffReview` to distinguish locally
accepted requests from model calls. The native SDK comparison
also changes the execution loop. These are paired outcomes from separate
generations. Inspect the first divergence and provider errors before
attributing a difference to review.

For a **paid** run, set `OPENROUTER_API_KEY` and `MODEL_REASONING` and add
`--live --max-calls 500` to the `node eval/compare.mjs` command (36 turns). Use a separate file
per run. Repeat with the same model and fixtures to assess variation.

To inspect individual answers side by side in Promptfoo, import the saved
report locally. No API key or model calls are needed for this step.

```sh
HARNESS_REPORT=/tmp/harness.json npx --yes promptfoo@0.128.0 eval -c eval/promptfooconfig.mjs --no-cache
npx --yes promptfoo@0.128.0 view
```

With `HARNESS_REPORT`, Promptfoo skips execution and displays recorded grades.
Timings describe the import. Use the JSON report for model calls,
latency and pricing. Keep reports local if they contain sensitive data.

### Isolate one feature at a time

Keep the 12 quick checks stable for regression tracking. Scripted replay uses
the expected lookups and cannot establish whether a layer improves accuracy.
Use the expanded comparisons before considering a change.

| Suite | Cases per mode | Coverage |
| --- | ---: | --- |
| ledger | 32 | The original 12, 12 booking edge cases and 8 product questions |
| schema | 26 | All unambiguous reads with output schemas |
| recovery | 26 | The same reads with an injected rejection on both agent paths |
| history | 6 | Three business days, each with and without a later correction |

[Additional cases](challenges.mjs) cover zero counts, equal values from
different sources, multi-field requests, corrections and missing dates.
The product tasks adapt the shop, warehouse, register and catalog contrast
from the [wine probes](journeys/hints.mjs). A correct number from the wrong
product or source fails. A correct number with the wrong JSON key also fails
the contract. Inspect the evidence before calling a format error a factual error.


```sh
for suite in ledger schema recovery history; do
  node eval/compare.mjs --suite "$suite" --repeat 2 > "/tmp/$suite.json"
done
node eval/report.mjs /tmp/{ledger,schema,recovery,history}.json
```

Every suite includes the native SDK and the default agent. Compare
each control **to** the reviewed agent to measure the added feature.

| Suite | Control | What changes |
| --- | --- | --- |
| ledger | sdk-repeat | A second native sample estimates model variability |
| ledger | no-classification | Skip the joint difficulty and initial read decision with a fixed generation model |
| ledger | agent | Accept operation review requests locally |
| schema | no-summary | Remove only the available tool signatures from review inputs on reads with output schemas |
| recovery | stop-on-rejection | Stop at the first injected read rejection. The reviewed agent may recover |
| history | verbatim | Return an empty local summary to retain uncompressed history. The reviewed agent can summarize and review the handoff |

The recovery probe forces the first tool verdict on both agent paths.
Native has no reviewer. This measures recovery under an injected fault,
not the frequency of false rejections. In scripted recovery, L06 needs four
serial reads and a final answer after the forced rejection. This exceeds five
steps. The report counts it as a failure and the test verifies that all four
reads completed before the limit. The history probe tests both remembering
and revising a choice across nine turns. Synthetic setup is outside the measurement.
Only the final turn is billed in a live history probe.

Check `summary[].seen` for actual exposure, including forced rejections,
summary attempts and handoff reviews. A feature may never trigger. Each
repetition rotates the execution order. `allTrialsPassed` is the fraction
of questions solved on every trial. This is [τ-bench](https://arxiv.org/abs/2406.12045)
pass^k with k equal to the number of repetitions, computed per question
before averaging. Compare against native disagreement
before attributing small changes to code. Avoid adding up feature deltas
or combining scripted scores with paid trials. Review safety separately
with the [journey checks](journeys/README.md).

A tool proposal can pass with just one requested, previously unread fact
for the right target. Grade each answer against the requested fields and
evidence available at that moment. `judged` excludes missing verdicts,
handoff reviews and injected decisions. False accepts and false rejects
count decisions, so one turn can contribute more than once. Check the
step limit and extra reads separately. Cost per net win is undefined if
there is no net gain or any cost is unknown.

**Every layer must earn its tokens.** Inspect both wins and losses across
models and repeated trials. Keep access controls, validation, approval and
forbidden-effect tests mandatory. These read-only comparisons cannot tell
you whether a write is safe. A small lead in one domain is insufficient
evidence to remove a layer.

The **Harness impact** workflow replays all suites on relevant PRs, weekly
and before release publication. It publishes a job summary and keeps JSON
artifacts for 30 days.
The weekly run also checks the Promptfoo CLI against all 36 scripted turns.
Scheduled live calls are off by default. To track model drift, configure
`HARNESS_WEEKLY_MODEL` and a dedicated, provider-capped `HARNESS_WEEKLY_KEY`.
Compare the two quick trials in each weekly artifact with the previous run
using the same fixture hash and model. Changes to the SDK or prompts can
also change results. Manual runs on main measure one suite. Providing a model ID opts into
paid OpenRouter calls using the repository secret `OPENROUTER_API_KEY`.
Use a key with a provider-side spending limit. `--max-calls` caps generation
and decision attempts at the provider interface, not HTTP retries or dollars.
Exceeding it fails the run without scoring partial pairs. Inspect the saved
JSON with the same Promptfoo command above.

## Run a live comparison

**Live runs send data to an external service and incur charges.** Set `OPENROUTER_API_KEY`.
Optionally select models with `MODEL_ROUTINE`, `MODEL_REASONING` and `MODEL_ADVANCED`.

```sh
npm run --silent eval -- --live > /tmp/assistant-live.json
node -p "require('/tmp/assistant-live.json').summary"
```

The [fixtures](cases.mjs) cover N001 through N008 and E001 through E004. The service receives the questions,
synthetic business dates and time periods, tool definitions and lookup results. Expected answers and grading notes
stay local. The fixtures use no restaurant database.

Each question runs with three generation strategies. Two pin the model to routine or advanced, and the third
selects it automatically. Jev makes decisions in all three. The order rotates by question for a total of 36 turns.
Each turn allows up to five generation steps, checks a 12,000-token budget between steps and times out after
60 seconds. Decisions and retries may also incur charges.

Every turn starts with fresh conversation history. Automatic routing ignores past reviews, costs and token counts.
`calibration` groups the two fixed strategies by model and difficulty. Count accepted reviews separately from
correct answers.

## Read the report

Rates use all trials for each strategy unless specified below.

- `completion` requires the expected JSON answer, exactly the right ledgers and business day, and evidence for every value.
  `answerMatch` checks the answer alone. In `rows`, `mismatch` flags a different final answer.
- `toolAccuracy` checks the ledger and business day. N005 requires two distinct lookups. Clarification cases earn
  credit only for zero calls and the correct question.
- `extraCalls` counts all calls except the first lookup of each required ledger for the target day.
  Looking up the wrong day and then correcting it still fails the strict completion check.
- `unnecessaryQuestion` flags needless clarification. `unsupported` flags values missing from the results for the
  same ledger and business day. Its denominator includes only gradeable replies.
  Free prose, empty replies and ambiguous JSON (including duplicate keys) fail
  the task and count toward `ungradedClaims`. Their `unsupported` value is
  `null`. Inspect the original `reply` to assess those claims.
- `escalation` measures how often a turn uses more than one generation model. `p95ms` is the 95th percentile
  of turn duration in milliseconds. `errors` counts turns that reported an error or threw an exception.
- `inputTokens` sums input tokens across all turns and is `null` if a count is missing.
  `costPerSuccess` divides total cost, including failed turns, by the number of successes. If any cost is unknown,
  total cost and cost per success are both `null`. Zero successes also gives a `null` cost per success.

Inspect `rows` for each question's models, tool arguments, results, reply and cost.
Errors and replay mismatches produce a nonzero exit code. Incorrect live answers remain in the report
even when the command succeeds. Review the scores before choosing a strategy.

## Audit model inputs

Run `node eval/context.mjs` offline to compare one synthetic read tool with 119.
The script measures UTF-8 bytes after JSON serialization. It measures decision inputs for classification
and review, and reports the SDK prompt and tool definitions separately for generation.
Provider framing, token counts and cache hits are outside this measurement.

- Check that ordinary generations in a turn share the same system messages. Retry instructions and date changes
  can alter the prompt.
- The classifier narrows the first lookup only. The next generation sees all authorized reads so it can follow up
  on the result. With 119 synthetic tools, the first set of definitions took 282 bytes and the next took 33,804.
  Limit tools by permission and task, and check the length of each definition.
- By default, the runtime omits ordinary tool results over 16 KiB. Paginate lists and compute totals in the application.
  The model input limit excludes tool definitions sent separately. Bound custom display data in the host too.
- Keep enough evidence for review. Use a Read tool for a lookup.
- The [history example](../examples/typescript/history.mjs) distinguishes prior answers from current lookups.
  Avoid reinserting summarized turns. Treat past tool results as observations made at a particular time.

The last part of `node eval/context.mjs` holds the summary and most recent exchange constant and shows what
`recallTurns` adds. A minimal recent window keeps the searchable archive separate. Recall can retrieve a unique
reference number, an unrelated exchange with similar wording or an old instruction that conflicts with the
summary. This checks which strings were selected. It does not measure answer accuracy or summary quality.

## Historical routing results

The following two experiments used the original Japanese fixtures. The English prompts now in the repository
can change token counts, decisions and costs. Establish a fresh baseline before comparing new results.

Before removing automatic adjustments, we ran each strategy once over the same 12 synthetic questions in the
same order. GPT-5.4 nano and mini handled generation. Jev 1.14.0 made decisions. Automatic routing used mini for
both reasoning and advanced. The history variant included measurements from both fixed strategies up to the
previous question. We set aside attempts interrupted by network failures. Completed runs include retries and
failures at the step limit.

| Strategy | Strict successes | Extra lookups | Total input tokens | Mean seconds | Estimated total USD |
| --- | ---: | ---: | ---: | ---: | ---: |
| Fixed nano | 5 | 1 | 66,027 | 5.39 | 0.00716 |
| Fixed mini | 9 | 0 | 39,719 | 4.58 | 0.01236 |
| Automatic | 7 | 1 | 48,822 | 4.13 | 0.01434 |
| Automatic with history | 6 | 1 | 46,582 | 4.41 | 0.01388 |
| Automatic with shorter classification criteria | 5 | 2 | 41,710 | 4.58 | 0.01301 |

We reran the last question with shorter criteria separately after a disconnect. All three automatic strategies
made the same initial selections. We found no evidence that history improved those choices. The small samples
per difficulty level and limited model combinations make it hard to attribute differences in success to routing.

A separate classification check used three questions per category, including simple conversions, matching and
planning under constraints. Detailed criteria matched the expected tier on eight questions and shorter criteria
on nine. Shorter criteria saved 90 input tokens per question. We set no quality threshold from this sample.

### First lookup and answer correction

At commit `e001df4`, we ran each condition once per synthetic question and rotated the order across all 12.
GPT-5.4 nano and mini generated answers. Jev 1.14.0 handled classification and review. The limits were five steps
and 12,000 tokens. We repeated two interrupted attempts and report completed runs below. Cost estimates use
input, cache and output prices.

| Condition | Strict successes | Answer matches | Lookups (extra) | Input tokens | Total USD | Median seconds |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Baseline | 6/12 | 7/12 | 8 (2) | 44,802 | 0.014353 | 3.57 |
| Combine correction reasons under `retry` | 7/12 | 7/12 | 6 (0) | 43,059 | 0.015151 | 3.95 |
| Skip only the baseline lookup classification | 6/12 | 7/12 | 6 (1) | 45,129 | 0.014761 | 3.41 |
| Skip classification and use mini throughout | 6/12 | 7/12 | 6 (1) | 33,157 | 0.013608 | 2.89 |

Combining correction reasons removed the extra lookup on E001. In a separate experiment, we scripted the first
lookup, incorrect answer and rejection, then let mini and Jev handle the remaining steps. Both configurations
corrected two of two misinterpreted requests and two of two contradictions with the evidence. Arithmetic
corrections improved from one of two to two of two. All three cases can use the same instructions on the next
generation, so we grouped them under `retry`.

The sample is too small to establish equivalence or improved accuracy. Skipping lookup classification alone
increased input tokens and estimated cost. The fixed configuration also changed the model. We kept the initial
lookup selection. E003 and E004 saw repeated rejections. Check final answers and execution paths separately,
and verify correctness independently of review decisions.

## Compare runs with and without review

`node eval/compare.mjs --compare-review` replays the 12 read-only questions under four conditions.
Both fixed and automatic routing run with review enabled and disabled. The fixed strategy uses the reasoning tier
(`MODEL_REASONING` in live runs) and skips difficulty and initial lookup classification.
The harness handles skipped decisions locally at zero cost and zero tokens. With review disabled, it accepts
operation proposals locally. Normal input validation and grading still apply.

For a paid comparison, set the environment variables above and add `--live`. This sends 48 turns to external
services. Costs use provider reports when available and catalog estimates otherwise.
Compare `answerMatch`, `completion`, `costPerSuccess` and `p95ms` within each routing strategy.
The fixed and automatic strategies also differ in initial lookup classification, so comparing them cannot isolate
the effect of model selection. For E003 and E004, check that a clarification requires no lookup and no operation review.
The default replay reviewer always accepts, so replay scores cannot establish the value of review.

### Check the review path without a key

Run `node --test eval/grade.test.mjs` to check grading independently of model verdicts.
After the SDK build, `sh eval/turn/build.sh` also writes `eval/turn/dist/parity.json`.
Inspect `claimCheck` for the annotated fixtures. They compare a scripted claim
with executed calls and evidence. The incorrect quantity and a claim of a reservation
after only a stock lookup are negative controls for the grader. For a declined write, the replay requires a host response with no
approval, execution or further generation, even when the next scripted reply
claims success. These tests do not estimate real-world error rates.

In `node eval/compare.mjs --compare-review`, `reviewBytes` sums the UTF-8 bytes of JSON decision inputs where
external review would occur. Actual network traffic and billable tokens can differ.
In the original scripted run, each reviewed strategy made 21 reviews over 12 questions and used 48,758 bytes.
Recounting those inputs without system instructions gave 29,639 bytes. Keeping only application instructions
gave 36,116 bytes. That run used no runtime output schema. We did not measure how removing instructions
affected answer quality.

### Compare answer review inputs on Cloudflare

`node eval/cloudflare-review.mjs` constructs hypothetical answer review inputs from Direct generation messages for 12 synthetic questions offline.
Each question has a correct answer and an incorrect one with a changed number or clarification target.
For each candidate the proposal, question and lookup results stay fixed. The order alternates between the
normal instructions (`full`) and application instructions alone (`short`).
This experiment covers answer review only. It excludes pre-dispatch tool review and runtime output schemas.
The offline report measures JSON bytes. It cannot establish token savings or accuracy improvements.

For live measurements, provide a trusted local QA module that Node.js can load. Its `connect()` function
must return a session with a Workers AI `run` method and a `close()` method for cleanup.
Configure authentication and budget limits in that module. The following command makes 48 paid Jev review calls.

```sh
node eval/cloudflare-review.mjs --live ./path/to/qa-runtime.mjs my-gateway
```

Compare how often each variant accepts incorrect answers (`falseAccepts`) or rejects correct ones
(`falseRejects`) for the same questions and candidates. A missing verdict stops aggregation.

### Diagnosing a failed lookup

In the synthetic comparison report, `proposals` preserves every SDK call in each
generation before dispatch validation. An empty array means no tool call and
`null` marks a failed attempt. Match the one-based generation number in
`rejections` and `reviews` to distinguish a runtime refusal such as
`multiple_calls` from a review verdict on a read or an answer. Only `calls`
records actual ledger reads. Keep these raw arguments confined to synthetic inputs.

## Booking intent and effects

`npm run verify:built` runs `node eval/effects.mjs` (20 cases with grants
chosen in advance) and `node eval/intent.mjs` (ten scripted choices across two registrations with
both tools available, plus an intentionally wrong action). Neither uses
the network for inference. A wrong action may reach a confirmation, but
no case in the intent probe supplies approval.

For an opt-in paid pass, use the same trusted Workers AI QA adapter as
the review comparison. It must expose `run` returning parsed responses
and `close`. Set provider limits in the adapter. Six synthetic requests
can each trigger multiple model calls. Expected choices are used for
grading only. Inspect the returned text separately for factual errors.

```sh
node eval/intent.mjs --live ./path/to/qa-runtime.mjs my-gateway
```

Use `--compare` instead of `--live` for 60 paid conversations per adapter
profile (ten prompts, three repetitions, two registrations). Run once per
model profile and check the recorded models. Compare the automatically derived read against a separately registered estimate. Scripted
choices verify dispatch and grading only. They do not measure model accuracy.

## Follow one goal across turns

Run these from the repository root after `npm ci`. Both commands work without credentials.

```sh
node --test eval/journeys/*.test.mjs
node eval/journeys/run.mjs > /tmp/journeys.jsonl
```

The [journey suite](journeys/README.md) keeps the same booking through
price changes, corrections, approval and recovery. Each JSON line is one
attempt at a goal, including retries. Scripted choices test the host and
the grader. They cannot measure model quality or cost.
