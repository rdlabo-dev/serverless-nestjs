# Examples

Open the [Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/)
and choose **Python** with **Mock model**. No API key is needed.

**Restaurant** checks availability for four guests automatically. Select
**5 guests** and compare the two calls in **Inspector → Model**. The
`guests` argument changes from 4 to 5. Only 8 pm remains available.

## Compare two reads

In **Shared**, compare **Stock red** (12 bottles) and **Shortage red**
(8 more needed to reach 20). Both reads use the same simulated staff
permission. Switch from **Chat** to **MCP** to compare the same tools
with their public inputs and outputs. Select **Server setup** to see how the server
receives them. Python previews read definitions without making an MCP request. Return to **Chat** before continuing.

## Inspect a correction

Choose **Walkthrough**. The first question asks for red bottles.
**Reviewer** shows the rejected proposal for blue and the correction to red.
**Events** shows that the inventory tool ran only once.
Select **Reserve** to see the request stop before any change is saved.

## Inspect a lookup

In **Inventory**, compare **Red** (12), **Blue** (8) and **Rosé** (0).
The Python function reads a fixed set of counts. In your app, the same
typed function can query your inventory database.

## Inspect a recovery

Run `python -I examples/python/recovery.py` from the repository root after
[installing the SDK](README.md). The [SQLite example](../../examples/python/recovery.py)
simulates a lost response after a reservation commits.
After restart, look up the original operation ID in the journal. Reject
a different request with the same ID. For the original request, return
the saved receipt without calling the model or reserving again.

See [confirmation and recovery](confirmation.md) for the approval and journal flow.

## Run locally

Run these commands from the repository root with the SDK installed.

- [Share one function between chat and an MCP client](../../examples/python/shared.py) with `python -I examples/python/shared.py` after installing the [MCP extra](mcp.md).
- [Reopen a durable thread](../../examples/python/thread.py) with `python -I examples/python/thread.py`.
- [Compare JSON and SSE](../../examples/python/screen.py) with `python -I examples/python/screen.py` after `python -m pip install starlette httpx2`.
