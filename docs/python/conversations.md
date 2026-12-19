# Conversations

“For six?” makes sense after [the first availability check](README.md).
Create a thread once and call `await thread.run(question, context=shop)`
for each turn. `thread.run_streamed` accepts the same options. Each thread
serializes its turns and appends only completed question and answer pairs.
If the user corrects a request mid-turn, the saved question includes each
correction acknowledged by the steering queue, in order. Unconsumed
corrections stay in the queue. See [run options](api.md).

## Continue a conversation

Attach a store once and use a trusted owner scope from your application.

```python
async def reply(agent, store, owner, question, shop, thread_id=None):
    saved = agent.threads(store)
    thread = (saved.resume_thread(thread_id, scope=owner) if thread_id is not None
              else saved.start_thread(scope=owner))
    return thread.id, await thread.run(question, context=shop)
```

Use a stable nonempty owner string. Never accept a client-supplied scope.
Change the scope when the same tools expose different records. Start a new
thread when the tool set changes. Keep a retention policy for saved answers.
If you already manage history, `agent.run(question, prior=pairs)` accepts
ordered question and answer pairs.

## Resume an action

For a stored thread, show the pending preview from the [journal](confirmation.md)
and bind the user's decision to the returned `interrupt_id`.

```python
async def decide(thread, pending, approved, journal, shop):
    return await thread.resume(pending.interrupt_id, approved=approved,
                               journal=journal, context=shop)
```

Approval still requires the host's `approve` callback to verify the exact
record and current authority. A changed preview requires a new decision.
Use `recover` after a lost response. It cannot approve a pending change.

## Recover after a restart

[Run the SQLite example](../../examples/python/thread.py) with
`python -I examples/python/thread.py`. It reopens the database after a lost
connection and answers a follow-up using the completed turn.

For durable conversations, use `agent.threads(store)`. The host supplies
an async context manager `store(scope, thread_id)` holding an exclusive lock
across the turn. It yields an object with async `load()` and `save(snapshot)`.
Load returns the saved dictionary or `None` for a new conversation. Each save
must commit independently, including when the rest of the turn is interrupted.
Use a trusted owner scope and an operation journal separate from this store.

```python
async def resume(agent, owner, thread_id, run_id, shop):
    thread = agent.resume_thread(thread_id, scope=owner)
    return await thread.recover(run_id, context=shop)
```

Start with `agent.start_thread(scope=owner)`. Keep the thread ID and pass a
unique server-generated `run_id` to `thread.run` before work begins. Recovery
restarts a read from its saved question and completed history. Supply current
access and the original budget again. A durable budget needs a stable
nonempty `budget.scope`. Recovery and discard require the same account
scope. Keep the account balance in trusted storage. A budget stop during
approval leaves the pending decision available. The thread saves a
correction before acknowledging it to the queue. Repeated inference can incur charges.
For actions, use a versioned agent and pass the original `operation` and
`journal` on both calls. A claim resumes through reconciliation. Never create
a new operation to bypass an uncertain outcome. Use [discard](confirmation.md#cancel-before-dispatch)
to stop a pending request. Checkpointed turns reject `output`. Use a
local thread for typed turns.
