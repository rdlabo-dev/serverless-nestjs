# Examples

Open the [Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/)
and choose **Python** with **Mock model**. No API key is needed.

**Restaurant** checks availability for four guests automatically. Select
**5 guests** and compare the two calls in **Inspector → Model**. The
`guests` argument changes from 4 to 5. Only 8 pm remains available.

## Compare two reads

In **Shared**, compare **Stock red** (12 bottles) and **Shortage red**
(8 more needed to reach 20). Both reads use the same simulated staff
permission. **MCP** previews tool definitions without connecting to a server.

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

Consider a reservation that commits just before the connection drops.
After restart, look up the original operation ID in the journal. Reject
a different request with the same ID. For the original request, return
the saved receipt without calling the model or reserving again.

See [confirmation and recovery](confirmation.md) for the approval and journal flow.
