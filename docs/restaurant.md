# How the restaurant app connects an assistant

[Developer guide](../GUIDE.md) · [Screen API](screen.md)

A restaurant manager asks how many bottles were ordered, then corrects
the date. A valid date can still refer to the wrong day. Counting orders
also depends on which venue the manager can access and which records
count as orders.

1. **Authorize the request.** The restaurant app's configuration
   connects Workers AI, checks rate limits and binds the organization budget.
   The restaurant app verifies venue membership and decides which records can be read.
2. **Select and check a tool.** Agent Inside asks Jev about difficulty
   and candidate reads, routes the request and reviews the proposed call
   against the conversation. If review flags yesterday's date, the loop can
   request a correction before querying orders.
3. **Count from approved records.** The order tool
   applies The restaurant app's rules for quantities and prior order results.
   A previous answer alone cannot establish today's count.
4. **Deliver and account.** Core manages the model context, checks drafted
   answers, records usage and handles JSON or streaming delivery. The restaurant app
   owns encrypted transcript storage, the billing period and final UI.

The restaurant app uses the screen integration
because a selected booking and an action card carry application-specific
meaning. For a chat that needs only text and conversation history, start
with the [inventory server](../examples/server.mjs).

This example describes the code paths. The [offline demo](../README.md#watch-a-mistake-get-caught)
shows a scripted correction and cannot predict live review accuracy.
