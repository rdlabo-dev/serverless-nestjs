# Working on Agent Inside

Follow [CONTRIBUTING.md](CONTRIBUTING.md) for commands and checks.

## Design

- Keep Core and its public API small. Before adding a concept, export or tuning option, identify a consumer requirement and explain why existing APIs cannot meet it.
- Reuse existing abstractions. Remove obsolete paths. Avoid designing for hypothetical integrations.
- Leave business rules and application permissions with the host.
- Keep execution policy shared across providers. Derive state from existing facts whenever possible.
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
- Prefer the simplest implementation that preserves measured quality.
- Before adding a heuristic, test whether removing an existing one solves the problem.
- Keep heuristics only when evaluations demonstrate a measurable benefit.

## Agent experience

- Optimize for completing the user's task with minimal intervention.
- Let the model choose the next step within authorized capabilities.
- Apply new user input before continuing an outdated plan.
- Preserve completed side effects across retries and corrections.
- Ask only for information or decisions the agent cannot obtain.
- Test complete user journeys, including corrections and recovery.
