# History and recent messages

“Why did you say 12 yesterday when you now say 14?” requires both dated
observations. A fresh lookup gives today's number. The most recent chat
page may only mention delivery.

| View               | Default behavior                                                                                                                           |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `state.history`    | One entry per message, retaining the beginning and end of long text within 512 Unicode code points. Structured observations stay attached. |
| `state.pending`    | Verbatim messages after the accepted checkpoint and before the recent window.                                                              |
| `state.recent`     | The last six verbatim message strings, including confirmation and recovery turns.                                                         |
| `state.checkpoint` | A reviewed summary of earlier turns and the last reply it covers.                                                                          |
| Model input        | Restore the verbatim tail, select recent turns and dated observations, then pack the combined history under 16 KiB.                       |

Start a new
thread when you need a conversation without prior context.

[Compaction](../../sdk/typescript/core/src/context/compaction.ts) keeps the newest three turns outside the
summary by default. Compaction starts at six older turns or 4 KiB of
serialized older text, whichever comes first. For client-owned history, set thresholds on `transcriptFormat`
or `openTranscript` where the batch is planned. Corrections count with
their original question. The byte count includes UTF-8 JSON string encoding
and one delimiter per entry. Changing these thresholds leaves the recent
window and per-request batch limits intact.

The routine model merges a batch of up to eight entries into the last
checkpoint. If a single turn exceeds the batch size, the runtime splits
it at Unicode code point boundaries. Each part incurs its own generation
and Jev review against the source. The checkpoint advances only after
all parts pass. A missing or rejected verdict leaves the previous
checkpoint in place. The next request resumes at the same boundary. Persist the entire state. The compact index alone
cannot reconstruct the originals. Older states without `pending` remain
readable, but previously discarded text requires the original transcript.

### Split client and server

For a server that already persists conversation state, use `agent.threads({ conversations })`.
When the client owns the encrypted transcript, import `openTranscript` from
`@agent-inside/core/context`. This entry loads neither the AI SDK nor Zod at runtime.
See [required peers by entry point](api.md#compatibility-before-10).

Pass authorized rows in chronological order. A row has an `id` and a `speaker`
(`user` or `assistant`). Replies may include `replyTo` and a saved `checkpoint`.
Project only fields that the model is allowed to see.

Replies with `replyTo` match an earlier question by ID. Without it, the
reply belongs to the latest question. Use explicit IDs for interleaved
conversations. Multiple replies to one question count together for the
recent window. Each keeps its own ID for deduplication and resumption.
Use an [archive](#encrypted-history-with-cursor-pagination) to track whether older pages are still needed.
Pass `canCompact: false` while coverage is incomplete.

```ts
import { createTranscriptArchive, openTranscript } from '@agent-inside/core/context';

const archive = createTranscriptArchive(nextCursor);
const transcript = openTranscript(rows, {
  canCompact: archive.canCompact(rows),
  project: (question, reply) => JSON.stringify([question.safeText, reply.safeText]),
});
const result = await sendQuestion({ question, memory: transcript.memory });
const checkpoint = transcript.advance(result.checkpoint);
```

Save the returned checkpoint with the reply. For a follow-up UI step, send
`transcript.memory` again. A rejected or missing checkpoint restores the
uncompressed turns. Only a matching checkpoint advances the batch.
For Zod validation at an HTTP boundary, `memorySchemas({ maxIdLength, maxTextLength })`
from `@agent-inside/core/context/schema` returns the checkpoint and memory schemas.
These strip client-supplied `constraints`. When loading a checkpoint from your
own database, use `storedCheckpoint.safeParse(value)` from the same module to
preserve the original statements. Match `through` to a reply in the authorized
transcript before using the summary. If validation fails, rebuild from the
original messages. Full thread snapshots already perform this validation.
Each batch requires one ID per turn. The final ID must match `through`.
Rebuild older batches without IDs from the authorized transcript using `openTranscript()`.

For a bounded request, use `transcriptFormat` and call `openTurn().request()`.
Keep the full transcript in the application for later requests.

Generation and review receive the summary and any uncompressed turns that
fell outside the active window as untrusted background. The default managed
assistant allows three times the dialogue byte budget for those extra turns.
When the backlog
exceeds that space, the runtime flags incomplete context and keeps the most
recent complete turns. Only an accepted summary advances the boundary.
Keep the original transcript for exact quotations. A summary cannot authorize a write or replace a fresh read.

History uses the latest complete exchanges in order. By default, changing
the wording of a question cannot pull an older instruction across a gap.
An exact identifier such as a parcel number can fall outside that window.
Use application search for known records. Supply authorized fields as
`ephemeral` and avoid repeating turns already in the conversation.

For an existing client transcript, `transcriptFormat` from
`@agent-inside/core/context` binds role and event prefixes to the history
policy. Pass authorized rows to `openTurn` once per question. For a retry
pass the saved question as `saved`. Commit the turn in your UI only after
saving the question. Use a model-safe reply and allowlist evidence in `facts`.

```ts
const turn = history.openTurn(rows, question, { date: businessDate, previous, scope });
const body = turn.request({ controls }, { maxBytes: 65536, trimTail: 'controls' });
const reply = await send(body);
if (reply.checkpoint) turn.advance(reply.checkpoint);
turn.reply(reply.message, { sku: reply.sku });
```

Persist the accepted checkpoint with the reply. After a UI action,
`turn.event(tag, detail)` accepts a configured event prefix. Only trailing
events in the same scope carry over via `previous`. Reset it on account
changes. A filtered selection skips global memory.
[The public transcript example](../../examples/typescript/screen.mjs) shows
how to attach business dates and SKUs.

## Limits between steps

Managed and structured assistants default to 16 KiB for live tool results per
model input. When all outputs are cursor pages, the managed default allows
three 8 KiB pages (24 KiB total). Set `limits.maxToolOutputBytes` to change it
(minimum 128). The runtime measures UTF-8 JSON bytes and prefers recent
whole results. Tool arguments, message framing and omission notices are
outside this budget. Generation and review see
`{ completed: true, outputOmitted: true, originalBytes }` for an omitted
success. Error details become `tool_error_details_omitted`.
Return an aggregate or a page of records when the answer needs those facts.
The local result and retention policy are unchanged.

For known model sizes, optionally set `model.modelInputBytes` to a map such as
`{ 'small-model': 32768, 'large-model': 131072 }`. Each generation checks
the selected model's serialized messages, including system instructions.
Leave room for tool schemas, provider framing and output when choosing
these byte ceilings. They do not estimate tokens. Unlisted models have no
additional ceiling. Only whole older pending turns can be dropped. The
checkpoint and current request stay intact. If required messages alone
exceed the ceiling, the request stops before inference.

### Recovery within a turn

A managed or structured turn can retry one generation once within
`maxSteps` and the remaining token allowance. It uses the same model and
never replays a tool handler. The retry counts toward usage and is disabled
when provider-executed SDK tools are offered. A reported context overflow
requires a smaller prompt with the optional backlog removed. A transient
failure uses a short delay. Rate limits require an explicit retry delay.
Delays over one second, authentication errors, invalid requests and unknown
failures stop recovery. Cancellation interrupts the wait. Reported usage
from failed attempts stays in `usage.calls`, with the normalized reason
in `failure`. An unreported charge remains unknown.

Use `limits.maxTokens` with `run` or `runStreamed`.
At or above the threshold, the runtime stops starting further inference or
local actions. Zero disables work. A final answer already approved can return.
Check `turn.finishReason === 'budget_exceeded'` on Agent turns. Structured results expose `usage.budgetStopped`.
An in-flight request can exceed the threshold and its full reported usage
still counts. Keep provider output limits and account quotas separate.

### Acceptance and missing data

When the request exceeds the configured model input limit, the runtime
first shrinks registered tool results in order. A projection can preserve
scalar totals and mark the detail as omitted. If needed, the runtime drops
whole older dialogue pairs with a gap notice, then reduces remaining tool
details to completion notices. It stops if the protected input still cannot fit.

During summary review of a stored conversation, Jev also selects original
user statements that express constraints or corrections. The checkpoint
keeps selected statements in chronological order alongside the summary.
The model cannot supply replacement text. Newer corrections take precedence.
The runtime keeps the latest eight distinct selected statements of up to
1,024 UTF-16 code units each. Longer and older statements rely on the
reviewed summary. Selection depends on the reviewer.
Keep mandatory rules in application policy and exact IDs in private references.
Client-projected transcripts have no trusted speaker boundaries for this
selection and keep their existing summary review. Transcript helpers
accept byte and turn thresholds only.

The runtime compares the UTF-8 bytes of the escaped history message before
and after compaction. This measures the history portion only.
Inspect `compaction` on the final compact trace entry for a reviewed
candidate's sizes and acceptance. The runtime meters discarded work,
tries each batch once per request and keeps the old boundary on rejection.
A missing checkpoint target in a stored conversation blocks restoration and prevents automatic replacement. Repair the record before retrying.
Purge dependent summaries when deleting source records.

For encrypted conversations, set `expiresAt` to a trusted absolute Unix
millisecond deadline. Keep that deadline stable alongside the ciphertext.
The deadline binds the whole record. Missing or expired records return
undefined. Corruption rejects the load. This fixed conversation adapter
does not manage action claims. Never expire unresolved writes.

## Measure persisted history

Run `npm run eval:history` at the repository root. The offline fixture restarts the agent between samples and checks the oldest stock observation, message count and checkpoint. With a fixed 1,000-byte field per read, the encoded snapshot measured 46,162 bytes at 40 turns and 115,093 bytes at 100. At 100 turns, 95 bytes of serialized message content appeared again in the recent and pending arrays. This measures duplicate dialogue text only. Repeated tool results are separate observations. Decode timings depend on the machine.

Compaction bounds model input. Storage still grows with retained observations. Set a retention policy on the store and preserve unresolved writes and approvals.

## Encrypted history with cursor pagination

Create one `createTranscriptArchive<Row>(nextCursor)` from `@agent-inside/core/context` per authorized head.
Replace it on a scope change or a disjoint head. Pass `true` as the second argument if the head has a gap.
Before a turn, call `await archive.extend(load)`. Return up to one page per load as
`{ items, nextCursor }`, newest first, with `undefined` at any unreadable position.
The archive loads up to two pages, stops at gaps or repeated cursors and retains the cursor on a failed request.
Pass the contiguous chronological head to `archive.history(head)`, then use `archive.canCompact(rows)` on that result.
Keep the archive separate from scroll pagination.

## Application contracts

For database-backed chat, use `messageHistory` from the root and validate
trusted records with `storedCheckpoint` from `/context/schema`. Verify the
cursor belongs to the authorized conversation before reusing a summary.

`archive.retryable()` is true after a failed page load while the same cursor can be retried. A known permanent gap requires a new authorized history window.

Read `archive.status()` after loading pages. A complete archive with zero
rows represents an empty history. A pending archive still has older pages.
An incomplete archive has an unreadable row, a cursor cycle or a failed load.
Keep the readable suffix and tell the model when a comparison lacks evidence.
A later `extend` retries the failed cursor. Always stop on lost authorization.
Use `canCompact(rows)` to check for a usable checkpoint boundary separately.

### Corrections and past observations

The AI SDK chat path replays a contiguous suffix as dialogue. Earlier
unsummarized exchanges fit into a separate bounded backlog, newest first,
and are shown chronologically. A reviewed checkpoint represents older
dialogue. Dated observations may outlive the surrounding prose.
A gap or an inaccurate summary can hide a correction.
Ask for clarification or check a current record before relying on a past
value. See the [offline history example](../../examples/typescript/history.mjs).

[Developer guide](../README.md)
