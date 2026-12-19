# Python API index

Generated from source comments by `npm run api:update`.

## agent_inside

- `Agent` Bind a model to application tools and an optional approval callback. Plain functions are reads.
  - `handle` Handle a Starlette POST containing a message and return JSON or a server-sent event stream.
  - `cancel_pending` Return True if the journal atomically cancels the exact pending record before dispatch.
  - `start_thread` Start an empty conversation. Supply a trusted owner scope when using durable storage.
  - `resume_thread` Resume a trusted snapshot or stored thread ID under its original owner scope.
  - `stream` Yield progress events and a final run.completed event with the Result. Closing cancels unfinished work.
  - `run` Run one turn and return its Result. Reuse the operation ID and journal to recover a write.
- `Metered` Wrap a provider response or failure with its token count and optional charge details.
- `ProviderFailure` Report a failed provider call. Set replay_safe only when the generation can safely be retried.
- `Result` The outcome of one turn, including its finish reason, usage and any answer or proposal.
  - `status` Group finish reasons for display, reporting proposals and pending approvals as interrupted.
- `Thread` Serialize turns in one conversation and retain completed question and answer pairs.
  - `snapshot` Return the current local history, scope, tool names and any checkpoint for trusted storage.
  - `run` Run a question with the conversation history and save the exchange on completion.
  - `recover` Resume a stored checkpoint by run ID. For a write, supply the original operation ID and journal.
  - `discard` Return True when the matching checkpoint is cleared. A claimed write requires reconciliation.
  - `stream` Yield progress for this turn and save the conversation before yielding the final Result event.
- `Usage` Token counts and cost in USD for a turn, with per-call details. Unknown totals are None.
- `action` Mark a write that requires host approval. Set preview_enabled to offer its preview as a separate read.
- `proposal` Use the function signature to describe a draft. The agent returns reviewed arguments without calling it.
- `read` Configure read access, public output projection and optional cursor pagination.

## agent_inside.mcp

- `create_mcp_server` Serve an Agent or a request-scoped tool catalog at /mcp as a Streamable HTTP ASGI app.

## agent_inside.providers

- `openai_compatible` Create a Chat Completions provider. Reviews use a separate request and default to the same model.
