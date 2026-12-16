# Working on Agent Inside

Follow [CONTRIBUTING.md](CONTRIBUTING.md) for commands and checks.

## Design

- Keep a turn easy to follow from the user request to the result. A contributor should be able to find where a tool is authorized, executed and stopped without tracing a second implementation.
- Keep Core and its public API small. Before adding a concept, export or tuning option, identify a consumer requirement and explain why existing APIs cannot meet it.
- Reuse existing abstractions. Remove obsolete paths. Avoid designing for hypothetical integrations.
- Leave business rules and application permissions with the host.
- Share execution policy across providers and language bindings. Derive state from existing facts whenever possible.
- Implement portable decisions once in the [shared Rust turn core](runtime/turn/BOUNDARIES.md). Keep native I/O in the bindings. During the next release migration, test each consumer against the published TypeScript behavior before switching it over.
- When equally simple, decide once at the earliest layer that has all the facts and owns the decision. Pass the result downstream. Recheck mutable facts at the point of use.
- Remove redundant branches when fixing behavior.

## Agent behavior

- Reproduce an observable failure with a failing integration test first.
- Compute reliable answers deterministically when possible.
- Bound model-visible inputs, review unusually large items and preserve stable prompt prefixes where possible.
- Let models propose actions. Keep execution facts authoritative across providers, even when both generation and review are wrong.
- Treat reviewer acceptance as a decision. Verify factual claims against independent evidence.

## Evaluation

- Extend the existing harness for distinct failure modes. Duplicate cases distort comparisons.
- Separate scripted replay from live measurements. Use synthetic fixtures and keep paid calls opt-in.
- Compare quality, latency and cost together for routing changes. Establish a measured baseline before setting thresholds.
- Prefer the simplest implementation that preserves measured quality, including in evaluation code. Require a concrete improvement before adding complexity.
- Before adding a heuristic, test whether removing an existing one solves the problem.
- Do not hide missing evidence or unreliable behavior behind heuristics. Report the limitation and measure any proposed fix.

## Agent experience

- Keep setup simple for developers and complete the user's task with minimal intervention. Preserve working journeys when changing runtimes.
- Let the model choose the next step within authorized capabilities.
- Apply new user input before continuing an outdated plan.
- Preserve completed side effects across retries and corrections.
- Ask only for information or decisions the agent cannot obtain.
- Test complete user journeys, including corrections and recovery.
