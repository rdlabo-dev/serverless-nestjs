# Conversations

“For six?” makes sense after [the first availability check](README.md).
Pass completed question and answer pairs in `prior`, oldest first.
Omit `prior` to start a new conversation.

## Continue a conversation

Load the history for the signed-in user and conversation before each request.
Use an agent whose tools are authorized for the current request.

```python
async def reply(agent, question, prior):
    result = await agent.run(question, prior=prior)
    if result.status == "completed":
        prior.append((question, result.text))
    return result
```

Save the updated history in your application. Keep conversations isolated
across users and tenants. Only include content the current model and reviewer
may receive. Recheck current availability through the tool before booking.

## Resume an action

History gives the model context. A pending approval or an uncertain write
also needs the [original operation ID and journal](confirmation.md).
