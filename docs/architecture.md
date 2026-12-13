# Why we built it

[Developer guide](../GUIDE.md)

In the restaurant app the initial goal was simple. Let a low-cost model answer
restaurant staff by calling the APIs we already had. Jev could distinguish
“How many bookings today?” from “Can we fit both groups if one arrives late?”
But after each model response we still had to decide **whether to act,
whether to try again, and how much the whole request consumed**.

A model might request a valid lookup for the wrong day. A schema can catch
a missing date. A review can catch a date that contradicts the question.
The booking tool still has to check the actual business day and the user's
permissions. If the first attempt fails and only the final reply is counted,
the failed attempt disappears from the usage ledger.

[AI SDK's ToolLoopAgent](https://ai-sdk.dev/docs/reference/ai-sdk-core/tool-loop-agent)
provides per-step controls. [Deep Agents](https://docs.langchain.com/oss/javascript/deepagents/overview)
includes context summarization. The [Codex turn loop](https://github.com/openai/codex/blob/cc02805fc5bdf6690c3aae14678d5785c55909f8/codex-rs/core/src/session/turn.rs)
and [history manager](https://github.com/openai/codex/blob/cc02805fc5bdf6690c3aae14678d5785c55909f8/codex-rs/core/src/context_manager/history.rs)
informed our separation of a turn from its saved conversation. See the
[feature decisions and source links](../CODEX.md) for the comparison.

The gap for us was having to connect these policies again in every app.
We wanted a wine inventory assistant and a restaurant assistant to share
the same checks, escalation rules, evidence handling and accounting.
Only the host knows which records the user can access and which operations
are safe to perform.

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

One `run` is a **turn**. Each answer-model sample is a **step**.
Jev classifies a nonempty question once and reviews each eligible proposal.
Checks consume tokens but do not consume generation steps.

```mermaid
flowchart TD
  A["Restore history and recall relevant evidence"] --> B["Jev difficulty and confidence"]
  B --> C["Sample the chosen model"]
  C --> D{"Proposal"}
  D -->|Tool calls| E{"One offered call with valid input?"}
  E -->|No| X["Record rejection"]
  E -->|Yes| F{"Jev approves the action?"}
  F -->|No| X
  F -->|Yes| G["Tool checks permissions and runs"]
  G -->|Rejected| X
  G -->|Success| H["Feed back result at the same tier"]
  D -->|Text| I{"Jev approves the answer?"}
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

- **Start cheap when justified.** Routine requires Jev confidence of at
  least 0.8. Uncertain or missing classifications select reasoning. An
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
  promote one tier. A rejected draft after an action uses the existing
  evidence. A `lookup` verdict may request another authorized read before a
  write. The reviewer cannot grant new permissions.
- **Count every generation.** The managed assistant defaults to four steps.
  Structured plans default to two proposals with room for a final draft.
  An explicit `maxSteps` includes drafts and corrections.
- **Fail safely.** A missing review ends the turn as unavailable. Repeating
  rejected arguments without new evidence ends the turn without dispatch.
  Throwing from a tool ends
  the turn. Returning `undefined` rejects the call, so do that before any
  side effects. The host must authorize operations and make writes idempotent.
  Jev can misjudge a proposal and cannot guarantee factual accuracy.

Jev receives the question, recent messages and prior-context flag for classification.
Review sends model-visible messages, including tool results, and the
proposal. Only supply data authorized for both services. The tool's
`retain` and `references` hooks affect later history. They do not redact
the current tool result.
