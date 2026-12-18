# Conversations

“For six?” makes sense after [the first availability check](README.md).
Create a thread once and call `await thread.run(question, context=shop)`
for each turn. `thread.stream` accepts the same options. Each thread
serializes its turns and appends only completed question and answer pairs.
If the user corrects a request mid-turn, the saved question includes each
correction acknowledged by the steering queue, in order. Unconsumed
corrections stay in the queue. See [run options](api.md).

## Continue a conversation

Save a snapshot in trusted storage. Look it up using the authenticated
tenant and user. Load the caller's current services separately on each request.

```python
async def reply(agent, question, shop, owner, saved=None):
    thread = (agent.resume_thread(saved, scope=owner) if saved is not None
              else agent.start_thread(scope=owner))
    result = await thread.run(question, context=shop)
    return result, thread.snapshot()
```

Use a stable nonempty owner string. A different scope cannot resume the
snapshot. Never accept a client-supplied snapshot or scope. A snapshot
contains the thread ID, scope, available tool names and transcript. Start a new
thread if the tool set changes or a legacy snapshot lacks this binding. Change
the scope when the same tools expose different records. It holds no services or
approval authority. Lock storage across load, run and save when multiple
processes can handle one conversation. Keep a retention policy for saved
answers. If you already manage history, `agent.run(question, prior=pairs)`
accepts ordered question and answer pairs.

## Resume an action

History gives the model context. A pending approval or an uncertain write
also needs the [original operation ID and journal](confirmation.md).

## Recover after a restart

[Run the SQLite example](../../examples/python/thread.py) with
`python -I examples/python/thread.py`. It reopens the database after a lost
connection and answers a follow-up using the completed turn.

For durable conversations, pass `storage=store` to `Agent`. The host supplies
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
snapshot-managed thread for typed turns.
