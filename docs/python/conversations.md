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
contains the thread ID, scope and transcript. It holds no services or
approval authority. Lock storage across load, run and save when multiple
processes can handle one conversation. Keep a retention policy for saved
answers. If you already manage history, `agent.run(question, prior=pairs)`
accepts ordered question and answer pairs.

## Resume an action

History gives the model context. A pending approval or an uncertain write
also needs the [original operation ID and journal](confirmation.md).
