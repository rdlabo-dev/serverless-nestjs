# Python API index

Generated from source comments by `npm run api:update`.

## agent_inside

### `Agent`

```python
Agent(model, *, tools=(), approve=None, contract_version=None)
```

Bind a model to application tools and an optional approval callback. Plain functions are reads.

#### `handle`

```python
handle(self, request, *, output=None, serialize=None, serialize_proposal=None, **options)
```

Handle a Starlette POST containing a message and return JSON or a server-sent event stream.

#### `threads`

```python
threads(storage)
```

Attach an exclusive conversation store to a new agent sharing this model and its tools.

#### `start_thread`

```python
start_thread(*, scope=None)
```

Start an empty conversation. Supply a trusted owner scope when using durable storage.

#### `resume_thread`

```python
resume_thread(thread_id, *, scope=None)
```

Resume a stored thread by ID under its original owner scope.

#### `run_streamed`

```python
run_streamed(question: str, **options)
```

Yield progress events and a final run.completed event with the Result. Closing cancels unfinished work.

#### `run`

```python
run(question: str, *, context=None, output=None, max_steps=None, max_tokens=None, journal=None, prior=(), max_parallel_reads=None, steering=None, operation=None, budget=None, on_event=None, run_id=None) -> Result
```

Run one turn and return its Result. Reuse the operation ID and journal to recover a write.

### `Metered`

```python
Metered(value: object, tokens: int | None, charge: dict | None = None)
```

Wrap a provider response or failure with its token count and optional charge details.

### `ProviderFailure`

```python
ProviderFailure(reason: str | None = None, retry_after_ms: int | None = None, replay_safe: bool = False, status: int | None = None, code: str | None = None)
```

Report a failed provider call. Set replay_safe only when the generation can safely be retried.

### `Result`

```python
Result(text: str | None, finish_reason: str, usage: Usage, run_id: str = (lambda: str(uuid.uuid4()))(), error_code: str | None = None, retry_after_ms: int | None = None, output: object = None, proposal: dict | None = None, interrupt_id: str | None = None, trace: tuple = ())
```

The outcome of one turn, including its finish reason, usage and any answer or proposal.

#### `status`

Group finish reasons for display, reporting proposals and pending approvals as interrupted.

### `Thread`

```python
Thread(agent, thread_id=None, *, scope=None)
```

Serialize turns in one conversation and retain completed question and answer pairs.

#### `run`

```python
run(question, **options)
```

Run a question with the conversation history and save the exchange on completion.

#### `resume`

```python
resume(interrupt_id, *, approved: bool, journal, **options)
```

Approve or decline the exact pending action in this stored conversation. The host rechecks approval.

#### `recover`

```python
recover(run_id, **options)
```

Recover a checkpoint by run ID with its original journal. Recovery never grants approval.

#### `discard`

```python
discard(run_id, *, context=None, journal=None, operation=None, budget=None)
```

Return True when the matching checkpoint is cleared. A claimed write requires reconciliation.

#### `run_streamed`

```python
run_streamed(question, **options)
```

Yield progress for this turn and save the conversation before yielding the final Result event.

### `ToolKind`

Choose a read, an approved write, or a draft returned without execution.

### `Usage`

```python
Usage(input_tokens: int | None, output_tokens: int | None, total_tokens: int | None, cost: float | None, calls: tuple = ())
```

Token counts and cost in USD for a turn, with per-call details. Unknown totals are None.

### `tool`

```python
tool(*, kind: ToolKind, enabled=True, preview=None, preview_enabled=_AUTO, to_model_output=None, paginate=False)
```

Declare a tool role and access policy. Action previews are shared in chat by default. Pass preview_enabled=False for confirmation only.

## agent_inside.mcp

### `create_mcp_server`

```python
create_mcp_server(name, *, tools, allowed_hosts, allowed_origins=(), version='', max_calls_per_second=100, context=None, operation=None, tool_metadata=None, title=None, description=None, instructions=None, website_url=None, icons=None, on_list_resources=None, on_list_resource_templates=None, on_read_resource=None, on_list_prompts=None, on_get_prompt=None, on_completion=None)
```

Serve an Agent or a request-scoped tool catalog at /mcp as a Streamable HTTP ASGI app.

## agent_inside.providers

### `openai_compatible`

```python
openai_compatible(*, base_url: str, api_key: str, model: str, reviewer: str | None = None, client=None)
```

Create a Chat Completions provider. Reviews use a separate request and default to the same model.
