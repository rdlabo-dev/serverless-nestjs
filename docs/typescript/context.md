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

Set `recentCount` to choose how many messages to keep in `state.recent`.
It also affects which recent turns the model sees verbatim. With
`recentCount: 0`, the array is empty, but the model can still receive
pending messages, summaries and relevant past observations. Start a new
thread when you need a conversation without prior context.

[Compaction](../../sdk/typescript/core/src/context/compaction.ts) keeps the newest three turns outside the
summary by default. Compaction starts at six older turns or 4 KiB of
serialized older text, whichever comes first. To change either threshold,
set `compaction` on `createAgent` or on `createStructuredAgent` for
stored conversations and threads.

```ts
const agent = createAgent({
  model,
  tools,
  compaction: { turns: 12, bytes: 8192 },
});
```

Both fields are optional positive integers. Omitted fields retain their
defaults. For client-owned history, set the same option on `transcriptFormat`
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

For a server that already persists conversation state, configure `storage.conversations` on the agent.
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
`dialogueRows(rows)` groups replies with questions for replay. Compaction
follows reply order so late corrections remain after a saved checkpoint.
A paginated client can use `hasCheckpointBoundary(rows)` to check whether
the referenced turn and the reply carrying the checkpoint are both present.
If any later reply references a missing question, keep loading older pages.
While pages remain and this check is false, pass `canCompact: false`.
Even after loading every page, an explicit reference to a missing question
after the checkpoint keeps compaction paused. Restore the missing question
or resolve the broken reference in the source archive before advancing.

```ts
import { hasCheckpointBoundary, openTranscript } from '@agent-inside/core/context';

const transcript = openTranscript(rows, {
  canCompact: allEarlierPagesLoaded || hasCheckpointBoundary(rows),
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
If batch IDs are provided, they must match the number of turns and end at `through`.

Use `packWithMemory` from `@agent-inside/core/context` to prepare a JSON request.

```ts
const request = packWithMemory(
  { messages, controls },
  {
    maxBytes: 65536,
    memory,
    visible: visibleReplyIds,
    trimTail: 'controls',
  },
);
```

The runtime reserves space for the checkpoint, trims only the selected array
from the end, and fits pending history into the remaining UTF-8 bytes.
Supply the IDs already present in the retained dialogue to avoid duplicates.
An oversized batch returns to the pending queue. Missing history is flagged.
Required fields that cannot fit raise a `RangeError`. Keep the original
transcript for later requests. For custom layouts, `memoryReserveBytes`
and `fitMemory` remain available.

Generation and review receive the summary and any uncompressed turns that
fell outside the active window as untrusted background. The default managed
assistant allows three times the dialogue byte budget for those extra turns.
The restaurant app uses the remaining space in its 64 KiB request after packing screen
controls, current dialogue and the checkpoint update. When the backlog
exceeds that space, the runtime flags incomplete context and keeps the most
recent complete turns. Only an accepted summary advances the boundary.
Keep the original transcript for exact quotations. A summary cannot authorize a write or replace a fresh read.

History uses the latest complete exchanges in order. By default, changing
the wording of a question cannot pull an older instruction across a gap.
An exact identifier such as a parcel number can fall outside that window.
For a known need, supply an AI SDK `recall` policy with `activeBudget` and
`searchable`, or set `searchable` or `subjects` on `transcriptFormat`.
[Keyword matching](../../sdk/typescript/core/src/context/recall.ts) can select an
unrelated turn with similar phrasing. Project only authorized text.
[Final packing](../../sdk/typescript/core/src/context/history.ts) keeps that archive group together or drops
it together. The byte limit applies to the history envelope, excluding
system instructions, schemas, in-turn feedback and output.

Tool results are retained by default. Use `{ tool, retain, references }`
to project a smaller result and keep private references out of later model
messages. See [the projection example](../../examples/typescript/stock.mjs).

For a fixed conversation on `@agent-inside/core/structured`, bind `encryptedConversation({ scope, key, load, save })`
as the conversation store. Use an AES-GCM CryptoKey and a unique authorized
conversation scope. Load ciphertext bytes (or undefined) and save bytes.
The host manages keys and access. Structured reads retain observations
separately from recent messages, newest first within the evidence budget.
Only return facts suitable for storage and future model calls.

For an existing client transcript, `transcriptFormat` from
`@agent-inside/core/context` binds role and event prefixes to the history
policy. Pass authorized rows to `openTurn` once per question. For a retry
pass the saved question as `saved`. Commit the turn in your UI only after
saving the question. Use a model-safe reply and allowlist evidence in `facts`.

```ts
const turn = history.openTurn(rows, question, { date: businessDate, previous, scope });
const body = turn.request({ controls }, { maxBytes: 65536, trimTail: 'controls' });
const reply = await send(body);
const checkpoint = turn.advance(reply.checkpoint);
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
three 8 KiB pages (24 KiB total). Set `maxToolOutputBytes` to change it
(minimum 128). The runtime measures UTF-8 JSON bytes and prefers recent
whole results. Tool arguments, message framing and omission notices are
outside this budget. Generation and review see
`{ completed: true, outputOmitted: true, originalBytes }` for an omitted
success. Error details become `tool_error_details_omitted`. A structured
`fromEvidence` draft requires all its facts. If they exceed the limit,
the runtime skips the draft and uses its fallback if supplied.
Return an aggregate or a page of records when the answer needs those facts.
The local result and retention policy are unchanged.

For known model sizes, optionally set `modelInputBytes` to a map such as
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

Use `limits.maxTokens` with `createAgent` or `run`. The lower-level `createStructuredAgent` accepts `maxTurnTokens`.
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
and after compaction. With a local tokenizer, set
`compaction.countTokens(message, model)` on a stored conversation agent.
The callback receives private history. Keep it local and synchronous.
A valid positive integer count must also decrease. An unavailable counter
falls back to the byte check. This measures the history portion only.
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

### Follow up on a numbered list

For typed requests, set `transcript: format` on `createAgentHandler` from `@agent-inside/core/ai-sdk`. Core reads the
validated input once, rejects a blank or missing final user message before
`prepare(input, question)`, and supplies the message and history automatically.
Return authorized tool context from `prepare` and omit `message` and `history`.
UI events stay in `question.events` and do not change reply indices.
By default observation fields stay outside the model dialogue. To include
verified reply evidence, configure `evidence(row)` on `transcriptFormat`.
Return `{ data: { items }, subjects: items.map(item => item.name) }` or
`undefined`. The `question.mentionedSubjects` list contains unique
subjects mentioned in the latest message or the preceding conversational
entry. These matches are routing hints only. Recheck access and live state
before acting on a reference.

Both `inspect(request)` and `read(request)` expose `userTexts`, a read-only
array of user messages in wire order, including repeated questions. It
preserves the original text after removing the user tag. Untagged messages
also count as user text. Replies, UI events and observation metadata stay
out of this array. Use it to match wording, never to establish authorization.

A packed request can attach at most one observation to each message index.
Combine all fields for that index into one object. Duplicate `turn` values
are rejected before projection, including on UI events. The built-in
transcript reader returns HTTP 400 through the request agent for this case.

Use `history.replyAt(turn)` on the result of `transcriptFormat(...).inspect(request)`.
An absent turn number selects the previous reply across UI events. A missing
explicit reference returns `undefined`. Ask for clarification in that case.

Resolve a user's selection against the original list before reading live data.

```ts
import { resolveChoices } from '@agent-inside/core/context';

const offers = [{ id: 'sizes', options: ['small', 'large'] }];
const selection = resolveChoices(
  offers,
  [{ key: 'sizes', numbers: [2] }],
  group => ({ key: group.id, items: group.options }),
);
```

The result contains `resolved` groups with the selected items and `pending`
groups in display order. Invalid positions and ambiguous groups reject the
whole selection. Use authorized offers and recheck permissions before acting.

Use `readSelection(fields, choiceSelections(groupFields, limits))` from
`@agent-inside/core/context/schema` when a lookup supports follow-ups.
A null selection refers to the preceding reply. A lone `readTurn` repeats
a specific lookup. A complete set of fields updates it or starts a new
lookup when `readTurn` is null. Numbered choices require the original turn.
Use required fields to distinguish a new selection from a repeat.

For exact names, `matchChoices(keys, labels, key => lists.get(key))` from
`@agent-inside/core/context` produces positions for `resolveChoices`.
A missing or ambiguous label in any group returns undefined. Check the
original scope before offering a list and ask for clarification if an
explicit reference cannot be resolved.

## Application contracts

For database-backed chat, use `messageHistory` from the root and validate
trusted records with `storedCheckpoint` from `/context/schema`. Verify the
cursor belongs to the authorized conversation before reusing a summary.

For client-owned history, the public exports of `/context` are
`transcriptFormat`, `createTranscriptArchive`, `openTranscript`,
`createReplySession`, `textPage` and the types `Checkpoint`, `Transcript`,
`TranscriptMessage` and `ReplyClaim`. The packing and compaction algorithms
remain experimental.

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
