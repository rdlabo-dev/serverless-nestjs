# Python API index

Generated from source comments by `npm run api:update`.

## agent_inside

- `Agent` Bind a model to application tools and an optional approval callback. Plain functions are reads.
  - `handle` Handle a Starlette POST containing a message and return JSON or a server-sent event stream.
  - `threads` Attach an exclusive conversation store to a new agent sharing this model and its tools.
  - `start_thread` Start an empty conversation. Supply a trusted owner scope when using durable storage.
  - `resume_thread` Resume a stored thread by ID under its original owner scope.
  - `run_streamed` Yield progress events and a final run.completed event with the Result. Closing cancels unfinished work.
  - `run` Run one turn and return its Result. Reuse the operation ID and journal to recover a write.
- `Metered` Wrap a provider response or failure with its token count and optional charge details.
- `ProviderFailure` Report a failed provider call. Set replay_safe only when the generation can safely be retried.
- `Result` The outcome of one turn, including its finish reason, usage and any answer or proposal.
  - `status` Group finish reasons for display, reporting proposals and pending approvals as interrupted.
- `Thread` Serialize turns in one conversation and retain completed question and answer pairs.
  - `run` Run a question with the conversation history and save the exchange on completion.
  - `resume` Approve or decline the exact pending action in this stored conversation. The host rechecks approval.
  - `recover` Recover a checkpoint by run ID with its original journal. Recovery never grants approval.
  - `discard` Return True when the matching checkpoint is cleared. A claimed write requires reconciliation.
  - `run_streamed` Yield progress for this turn and save the conversation before yielding the final Result event.
- `ToolKind` Choose a read, an approved write, or a draft returned without execution.
- `Usage` Token counts and cost in USD for a turn, with per-call details. Unknown totals are None.
- `tool` Declare a tool role and access policy. Reads can paginate, actions can expose a preview.

## agent_inside.mcp

- `create_mcp_server` Serve an Agent or a request-scoped tool catalog at /mcp as a Streamable HTTP ASGI app.

## agent_inside.providers

- `openai_compatible` Create a Chat Completions provider. Reviews use a separate request and default to the same model.
