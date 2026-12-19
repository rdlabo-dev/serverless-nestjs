# Why we built it

A restaurant manager asks, “Can we seat four tomorrow at seven?” The app
already has an availability check. It knows which restaurant the manager
works at, what counts as a business day and which tables are free.

The hard part was deciding **when to call that function**. A model can
supply a valid date for the wrong day. A schema checks the date format.
A reviewer can flag the mismatch. Only the booking service can check live
availability and the manager's current permissions.

“Book it” adds another decision. If a table was taken while the manager
read the preview, the service must reject the stale write. The confirmation
records what the user agreed to. It cannot hold the table on its own.
See [how to confirm a versioned action](typescript/confirmation.md).

[AI SDK's ToolLoopAgent](https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent)
provides per-step controls. [Deep Agents](https://docs.langchain.com/oss/javascript/deepagents/overview)
includes context summarization. The [Codex turn loop](https://github.com/openai/codex/blob/cc02805fc5bdf6690c3aae14678d5785c55909f8/codex-rs/core/src/session/turn.rs)
and [history manager](https://github.com/openai/codex/blob/cc02805fc5bdf6690c3aae14678d5785c55909f8/codex-rs/core/src/context_manager/history.rs)
informed our separation of a turn from its saved conversation. See the
[TypeScript design notes](../sdk/typescript/core/src/codex.md) for the comparison.

## Sharing a booking action

Suppose you already use AI SDK for chat and the official MCP SDK for HTTP.
A new rule lets a guest ask about prices through MCP but requires confirmation
in your app to change the booking.

| Work | With separate registrations | With Agent Inside |
| --- | --- | --- |
| Offer a quote | Connect the same quote function and input schema to both registrations. | Share [one action](typescript/tools.md#ask-what-would-change) with its automatic chat preview. |
| Restrict access | Apply the policy to chat, MCP discovery and direct calls. | Share the tools. Evaluate `enabled` against trusted request context. |
| Confirm in chat | Save the proposed change and compare it with current terms on approval. | Supply a locked thread store. The agent saves the command and requests a fresh decision if the preview changes. |
| Save the booking | Check ownership, version and idempotency in the service. | Keep those same checks. The action receives the approved version and idempotency key. |

If your existing integration already centralizes these checks, the savings
may be small. You can also [serve only MCP](../sdk/typescript/mcp/README.md#connect-a-route)
without running an agent. For chat, [measure the additional decisions](../eval/README.md#compare-with-ai-sdk)
against your own latency and cost limits.

## Execution boundaries

An agent defines the available operations and provider. A run owns one attempt
to execute a command. A thread connects runs for one authorized conversation.
A one-off run uses the same policy, loop and accounting without reading or
saving chat history. Each run returns a `RunResult`.

| Boundary | Contract |
| --- | --- |
| Host → tools | Resolve trusted identity and services per request. Check business rules at the operation. |
| Chat and MCP → tools | Share validation, permissions, approval and public result projection. MCP clients own their loop. |
| Thread → run | Lock by owner before resolving current access. Persist evidence and receipts without service objects or grants. |
| Run → provider | Check model capabilities before routing. Keep transport and provider details out of execution policy. |
| Run → usage | Settle once even after cancellation, a failed save or a closed stream. Observers never authorize work or settle charges. |
| Run → transport | Project public responses explicitly. Keep prompts, arguments and execution IDs server-side. |

A checkpoint identifies the original operation. Each new attempt has its own
observation ID and accounts only for new work. Recovery rechecks ownership,
execution version and billing scope. Reconcile uncertain writes before continuing.
The lifetime includes persistence and lock release even after HTTP headers are sent.

See [recovery](typescript/execution.md), [usage](typescript/usage.md) and [distribution tests](../test/README.md).
The runtime should depend on operation and provider contracts. SDK bindings,
schema conversion and telemetry export belong at the edges. The current
[peer matrix](typescript/api.md#compatibility-before-10) describes installed dependencies.

## A booking across turns

| Situation                                                              | What the assistant should do                                               |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| “Can we seat four at 7 pm?” with no date                               | Ask for the date and wait. Clarifying a missing fact is a successful turn. |
| “Tomorrow.”                                                            | Preserve time and party size. Check live availability for tomorrow.        |
| The model proposes today                                               | Correct the date before calling the tool. Keep the current tier.           |
| An authorized source can supply a missing fact | Read it and keep the evidence already obtained. |
| The guest asks about tomorrow but the venue only reports tonight | Explain that tomorrow cannot be checked. Do not infer that the venue is full. |
| The model miscalculates from valid results                             | Revise using those results. A stronger model may help.                     |
| Review is unavailable or rejected arguments recur without new evidence | Stop before dispatch and account for completed work.                       |

The managed assistant keeps a compact index of the full conversation and a separate recent window in the original wording. A reviewed checkpoint covers older turns. Messages between that checkpoint and the recent window remain available. A past lookup is a snapshot. Check current availability again before relying on it.

## The turn loop

A conversational run produces one **turn**. Each answer-model sample is a **step**.
For direct connections, the main connection handles classification.
An independent `reviewer` checks proposals when configured. Otherwise the
main connection also handles review. With one effective model, no explicit
classifier and no extra routing questions, the
[built-in direct connection](typescript/providers/chat-completions.md#choose-a-reviewer)
can skip difficulty classification. Proposed operations still require review. Ordinary replies go through local validation. Explicit media review also checks replies.
Model-based checks consume tokens without using generation steps.

The [Rust driver](../runtime/src/driver.rs) directs the turn. The
[TypeScript binding](../sdk/typescript/core/src/loop/turn.ts) calls the model,
validators and tools. This diagram covers in-app chat with local tools.
MCP clients control their own loop. Your app enforces access and human
approval in both cases.

```mermaid
flowchart TD
  A["Restore recent history and bounded evidence"] --> B["Classify if needed"]
  B --> S["Select an eligible model"]
  S --> C["Sample at the current tier"]
  C --> D{"Proposal"}
  D -->|Tool calls| E{"One valid offered call or an allowed batch of reads?"}
  E -->|No| X["Record rejection"]
  E -->|Yes| F{"Did review accept every call?"}
  F -->|No| X
  F -->|Yes| G["Check access and apply the confirmation policy"]
  G -->|Rejected| X
  G -->|Reads including previews| H["Feed back results in proposal order"]
  G -->|Action or proposal| T["Return the host reply, status or confirmation request"]
  D -->|Answer| I{"Does the reply meet output requirements?"}
  I -->|Yes| R["Return reply, history and usage"]
  I -->|No| X
  X --> J{"What needs repair?"}
  J -->|Declined write or ambiguous write target| T
  J -->|Missing detail or limitation for a read| Q["Restrict the next proposal to a question or explanation"]
  J -->|Same lookup rejected twice or only one lookup step left| Q
  J -->|Arguments or lookup| P["Repair within authorized scope at the same tier"]
  J -->|Invalid output or faulty reasoning| M["Promote if a higher tier is available"]
  J -->|Missing review or repeated rejected arguments| L
  H --> K{"Step remaining?"}
  Q --> K
  P --> K
  M --> K
  K -->|Yes| C
  K -->|No| L["Return fallback and usage"]
  D -->|Unavailable| L
```

- **Start cheap when justified.** When classifying, the routine tier requires
  confidence of at least 0.8 by default. An uncertain or missing verdict sets
  a reasoning minimum. An explicit advanced decision wins. The classifier receives recent text for follow-ups
  (up to six messages and 512 UTF-16 code units per message). Wording alone never forces a
  tier.
- **Check before executing.** The default is one local call. With
  [parallel reads](typescript/execution.md#parallel-reads), the runtime validates the
  entire batch and reviews each read separately before starting any.
  Mixed read/write batches are rejected. The provider
  may already have run server-side tools. Their results are replayed.
- **Keep progress.** A successful read, corrected argument, new lookup,
  clarification or explanation stays at the current tier. Invalid model
  output, a misunderstood task, unsupported facts or faulty reasoning can
  promote one tier. A `lookup` verdict may request another authorized read
  before a write.
- **Count every generation.** Each turn defaults to five attempts, including
  drafts, corrections and transport retries. Tool visibility does not change
  this limit. When a required lookup has one generation left, the agent uses
  it to explain what is missing. Ordinary text explanations finish locally.
- **Report declined operations.** If an undeclared field could change
  the target of a write, or review requests clarification or blocks it, the
  runtime reports that no action was taken. It does not ask the model to
  describe the outcome. A recoverable argument error can still be retried.
  If the model answers instead of correcting the write, the host reports
  non-execution. A new request or a fresh read result
  lets the model answer again. A read can support an answer about availability.
  Only an application receipt can establish that a reservation was made.
- **Fail safely.** A missing review ends the turn as unavailable. Repeating
  rejected arguments without new evidence ends the turn without dispatch.
  Throwing from a tool ends
  the turn. Returning `undefined` rejects the call, so do that before any
  side effects. The host must authorize operations and make writes idempotent.

The classifier receives the question, recent messages and prior-context flag.
Review sends model-visible messages, including tool results, and the
proposal. Only supply data authorized for both services. The tool's
`retain` and `references` hooks affect later history. They do not redact
the current tool result.

[Developer guide](README.md)
