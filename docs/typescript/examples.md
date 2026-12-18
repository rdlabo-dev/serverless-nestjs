# Examples

Open the [Playground](https://docs.rdlabo.dev/projects/agent-inside/playground/)
and choose **TypeScript** with **Mock model**. No API key is needed.

**Restaurant** checks availability for four guests automatically. Select
**5 guests** and compare the two calls in **Inspector → Model**. The
`guests` argument changes from 4 to 5. Only 8 pm remains available.

In **Inventory**, compare **Red** (12), **Blue** (8) and **Rosé** (0).

## Compare two reads

In **Shared**, compare **Stock red** (12 bottles) and **Shortage red**
(8 more needed to reach 20). Both reads use the same simulated staff
permission. Switch from **Chat** to **MCP** to compare the same tools
with their public inputs and outputs. Select **Server setup** to see how the server
receives them. The JSON comes from `tools/list` at build time. Return to **Chat** before continuing.

## Inspect a correction

Choose **Walkthrough**. The first question asks for red bottles.
**Reviewer** shows the rejected proposal for blue and the correction to red.
**Events** shows that the inventory tool ran only once.
Select **Reserve** to see the request stop before any change is saved.

To follow a correction in your app, [observe a run](api.md#observing-a-run).
For a complete integration, see how the [restaurant app](restaurant.md) shares
a stock lookup across chat, its own screen and MCP.

## Take the booking example to production

For a booking change in your app, verify each boundary before allowing writes.

| Boundary | Implementation | Verify before launch |
| --- | --- | --- |
| Identity | [Resolve the session and current grants](http.md#per-user-tool-permissions) on each request. Bind the service to the selected booking. | A different user cannot quote or resume it. A view-only token cannot list or invoke the action. |
| Confirmation | Display the target, changes and warnings in your UI. [Resume the stored command](confirmation.md) on an explicit decision. | Change the price before the click. The guest must see the new terms before saving. |
| Persistence | Use a [durable store with a cross-worker lock](confirmation.md#storage-and-failure-recovery). Save the claim before calling the service. | Restart a worker and replay the decision. Check the receipt and booking version. |
| Business write | Check current ownership and version atomically with the change and its unique receipt. | Lose the response after commit. [Reconcile the receipt](confirmation.md#reconcile-an-uncertain-write) before retrying. |

Keep MCP read-only for this workflow. To allow confirmed writes through
MCP, the [host must collect and consume its own approval](../../sdk/typescript/mcp/README.md#host-approval).
The chat decision belongs to the original thread.

## Run locally

Run `npm ci` in the repository root first.

- [List and call the inventory tool with an MCP client](../../examples/typescript/mcp.mjs) using `npm run example:mcp`.
- [Compare chat and MCP permissions](../../examples/typescript/shared.mjs) using `npm run example:shared`.
- [Connect a NestJS app](../../examples/typescript/serverless-nestjs/README.md#inventory-demo) or [use Hono on Workers](providers/cloudflare.md#use-the-handler-with-hono).
