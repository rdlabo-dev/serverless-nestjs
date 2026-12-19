# Working on Agent Inside

## Vision

**Make it feel like magic.** People should be able to accomplish more in
an app they already use, in their own words, while understanding and
controlling what happens.

## Design philosophy

**More capability, less to learn, less to do.**

When writing or reviewing **every PR**, ask what people can accomplish
and what they need to learn or do before and after the change. Check both
sides.

- For the person using the app, reuse reliable, authorized context. Ask
  when ambiguity matters. Keep required decisions and approvals visible.
- For the developer, start with an existing app function exposed as a tool.
  Let them focus on what it does. Reuse the definition across models and
  MCP without requiring them to learn each adapter's execution machinery.

Prefer removing a step or concept to adding a setting. Count work moved
into app code or prompts. Fewer exports alone do not make a task simpler.
Never trade intent, access controls or informed choice for fewer steps.

Apply **More capability, less to learn, less to do.** to the README and
docs as well. Walk through the same task before and after the change in
each supported language. Check what readers can accomplish, what they
must understand or install first, and how they know it worked. Keep
optional concepts out of the main path. Link where readers need to act
or verify a claim, and remove duplicate instructions when moving them.

## Product principles

Start with what a person wants to achieve in an existing app. The same
operation may be available through its UI, an in-app agent or MCP.

1. **Preserve intent.** Distinguish asking, exploring, drafting and committing. Permission to act does not establish a request to act. Apply corrections before continuing.
2. **Keep the app authoritative.** The host establishes identity, access and business facts. Recheck mutable conditions when committing a change.
3. **Make consequences understandable.** Before a consequential change, show the target, effects and material tradeoffs to the person deciding. A model verdict cannot grant human approval.
4. **Preserve user control.** Support clarification, correction, refusal and handoff to the app. Distinguish stopping pending work, recovering an uncertain outcome and undoing a completed write.
5. **Share capabilities, minimize disclosure.** Decide independently what each caller can invoke and which fields each recipient may see. Include model inputs, saved history and external clients.
6. **Verify outcomes.** Check the user's constraints against application facts or receipts. A completed run alone proves no business outcome. Resolve uncertain writes before retrying.
7. **Keep the simple path simple.** Start with one existing function. People who do not need a feature should not have to learn or configure it.
8. **Optimize for the whole goal.** Count retries, reviews, confirmations and recovery. Preserve safety and task success before reducing user effort, latency or cost.

## Standards

- Follow the official [MCP Tools](https://modelcontextprotocol.io/specification/2026-07-28/server/tools)
  and [Authorization](https://modelcontextprotocol.io/specification/2026-07-28/basic/authorization)
  specifications at the protocol boundary. Reuse tool definitions and host authorization across chat and MCP.
- Distinguish required behavior, recommendations, optional features and application guarantees.
  Explain the concrete gap before adding a custom protocol or public abstraction.
  Keep transport details in adapters and approval evidence with the host.

## Simplify before extending

Ask **How do we preserve quality after removing this setting?** Start with
the operation the application already runs. Reuse its implementation and
schemas. Prefer `enabled`, `inputSchema` and `outputSchema` for availability
and data boundaries. Keep authorization and business rules in the app.

Remove duplicated configuration first. Do not shift the work into renamed
options, prompts or AI-specific copies of application logic. Compare real
user outcomes and forbidden effects before and after removal. Fix regressions
in the framework before shipping. Preserve access, disclosure boundaries,
approval and evidence quality even when a model makes a wrong decision.

## Engineering guidelines

Follow [CONTRIBUTING.md](CONTRIBUTING.md) for commands, checks and
[function conventions](CONTRIBUTING.md#check-code-style).
Include the [impact assessment](CONTRIBUTING.md#review-every-pull-request)
in the PR. Reviewers must verify it against the diff and question avoidable
work. If neither workflow changes, a one-line reason suffices.

- **One fact, one owner.** Define each fact once and derive its other representations. A change should not require editing parallel lists, copied rules or display strings.
- **One decision, one implementation.** Put each rule at the boundary that owns it. Share it across providers and SDKs, and keep adapters focused on translating inputs and outputs.
- Keep a turn easy to follow from the user request to the result. A contributor should be able to find where a tool is authorized, executed and stopped without tracing a second implementation.
- Keep Core and its public API small. Add a concept, export or tuning option only for a concrete need the existing API cannot meet. Explain the gap.
- Reuse existing abstractions. Remove obsolete paths. Avoid designing for hypothetical integrations.
- Share execution policy across providers and language bindings. Derive state from existing facts whenever possible.
- Implement portable decisions once in the [shared Rust turn core](runtime/BOUNDARIES.md). Keep native I/O in the bindings. During the next release migration, test each consumer against the published TypeScript behavior before switching it over.
- When equally simple, decide once at the earliest layer that has all the facts and owns the decision. Pass the result downstream. Recheck mutable facts at the point of use.
- Remove redundant branches when fixing behavior.

Follow the [module boundaries](CONTRIBUTING.md#module-boundaries) and update
the [TypeScript source map](sdk/typescript/core/src/README.md) when moving responsibilities.

### Agent behavior

- Reproduce an observable failure with a failing integration test first.
- Compute reliable answers deterministically when possible.
- Bound model-visible inputs, review unusually large items and preserve stable prompt prefixes where possible.
- Ground proposals in the user's current intent and authorized app facts. Keep rejected proposals distinct from user input. A value found only in a rejected proposal cannot fill a missing field. Pair a case with an explicit target with one that needs clarification.
- Let models propose actions. Keep execution facts authoritative across providers, even when both generation and review are wrong.
- Treat reviewer acceptance as a judgment about the proposal. Check required human approval separately and verify factual claims against independent evidence.

### Evaluation

- Start behavior changes with a [user journey](eval/user-journeys.md). Record the expected outcome, forbidden effects and evidence.
- Extend the existing harness for distinct failure modes. Duplicate cases distort comparisons. Unexpected writes or disclosure fail the case regardless of average scores.
- Separate scripted replay from live measurements. Use synthetic fixtures and keep paid calls opt-in.
- **Every layer must earn its tokens.** Compare task gains, regressions, latency and cost against a repeated baseline. Keep authorization and safety checks mandatory regardless of average scores.
- Prefer the simplest implementation that preserves measured quality, including in evaluation code. Require a concrete improvement before adding complexity.
- Before adding a heuristic, test whether removing an existing one solves the problem.
- Do not hide missing evidence or unreliable behavior behind heuristics. Report the limitation and measure any proposed fix.

### Agent experience

- Preserve working journeys when changing runtimes.
- Let the model choose the next step within authorized capabilities.
- Preserve completed side effects across retries and corrections.
