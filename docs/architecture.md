# Why we built it

[Developer guide](README.md)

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
See [how to confirm a versioned action](confirmation.md).

[AI SDK's ToolLoopAgent](https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent)
provides per-step controls. [Deep Agents](https://docs.langchain.com/oss/javascript/deepagents/overview)
includes context summarization. The [Codex turn loop](https://github.com/openai/codex/blob/cc02805fc5bdf6690c3aae14678d5785c55909f8/codex-rs/core/src/session/turn.rs)
and [history manager](https://github.com/openai/codex/blob/cc02805fc5bdf6690c3aae14678d5785c55909f8/codex-rs/core/src/context_manager/history.rs)
informed our separation of a turn from its saved conversation. See the
[feature decisions and source links](codex.md) for the comparison.

The gap for us was having to connect these policies again in every app.
We wanted a wine inventory assistant and a restaurant assistant to share
the same checks, escalation rules, evidence handling and accounting.
Only the host knows which records the user can access and which operations
are safe to perform.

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

See [recovery](execution.md), [usage](usage.md) and [distribution tests](../test/README.md).
The runtime should depend on operation and provider contracts. SDK bindings,
schema conversion and telemetry export belong at the edges. The current
[peer matrix](README.md#compatibility-before-10) describes installed dependencies.

## A booking across turns

| Situation                                                              | What the assistant should do                                               |
| ---------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| “Can we seat four at 7 pm?” with no date                               | Ask for the date and wait. Clarifying a missing fact is a successful turn. |
| “Tomorrow.”                                                            | Preserve time and party size. Check live availability for tomorrow.        |
| The model proposes today                                               | Correct the date before calling the tool. Keep the current tier.           |
| A fact is missing                                                      | Request an authorized read and keep the evidence already obtained.         |
| The model miscalculates from valid results                             | Revise using those results. A stronger model may help.                     |
| Review is unavailable or rejected arguments recur without new evidence | Stop before dispatch and account for completed work.                       |

The managed assistant keeps a compact index of the full conversation and a separate recent window in the original wording. A reviewed checkpoint covers older turns. Messages between that checkpoint and the recent window remain available. A past lookup is a snapshot. Check current availability again before relying on it.

## The turn loop

A conversational run produces one **turn**. Each answer-model sample is a **step**.
The runtime uses a decision function (Jev) to classify questions and review
proposals. With one effective model and no extra routing questions, the
[built-in direct connection](providers/chat-completions.md#choose-a-reviewer)
can skip difficulty classification. It still reviews the proposed answer.
Model-based checks consume tokens without using generation steps.

The diagram follows a single local call. A reviewer checks whether the call
fits the request. Your app enforces access and any required human approval.

```mermaid
flowchart TD
  A["Restore recent history and bounded evidence"] --> B["Classify if needed"]
  B --> C["Sample the chosen model"]
  C --> D{"Proposal"}
  D -->|Tool calls| E{"One offered call with valid input?"}
  E -->|No| X["Record rejection"]
  E -->|Yes| F{"Does the call fit the request?"}
  F -->|No| X
  F -->|Yes| G["Check access and apply the confirmation policy"]
  G -->|Rejected| X
  G -->|Read| H["Feed back result at the same tier"]
  G -->|Action or proposal| T["Return the host reply, status or confirmation request"]
  D -->|Text| I{"Does the answer pass review?"}
  I -->|Yes| R["Return reply, history and usage"]
  I -->|No| X
  X --> J{"What needs repair?"}
  J -->|Missing detail or limitation| Q["Ask or explain without executing"]
  J -->|Arguments or lookup| P["Repair within authorized scope at the same tier"]
  J -->|Invalid output or faulty reasoning| M["Promote up to advanced"]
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
  confidence of at least 0.8. An uncertain or missing verdict selects reasoning. An
  explicit advanced decision wins. Jev receives recent text for follow-ups
  (up to six messages and 512 UTF-16 code units per message). Wording alone never forces a
  tier. An optional `reasoningSignal(question, hasPriorContext)` can impose
  an application-specific minimum.
- **Check before executing.** Two local proposals run zero tools.
  The runtime checks availability and registered validators before asking
  Jev to review the action. Only an explicit accept proceeds. The provider
  may already have run server-side tools. Their results are replayed.
- **Keep progress.** A successful read, corrected argument, new lookup,
  clarification or explanation stays at the current tier. Invalid model
  output, a misunderstood task, unsupported facts or faulty reasoning can
  promote one tier. A `lookup` verdict may request another authorized read
  before a write.
- **Count every generation.** The managed assistant defaults to four steps.
  Structured plans default to two proposals with room for a final draft.
  An explicit `maxSteps` includes drafts and corrections.
- **Fail safely.** A missing review ends the turn as unavailable. Repeating
  rejected arguments without new evidence ends the turn without dispatch.
  Throwing from a tool ends
  the turn. Returning `undefined` rejects the call, so do that before any
  side effects. The host must authorize operations and make writes idempotent.

Jev receives the question, recent messages and prior-context flag for classification.
Review sends model-visible messages, including tool results, and the
proposal. Only supply data authorized for both services. The tool's
`retain` and `references` hooks affect later history. They do not redact
the current tool result.
