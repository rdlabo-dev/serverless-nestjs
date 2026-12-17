# Share reads between chat and MCP

Let an external assistant check availability using the same tool as in-app
chat. The assistant supplies the model. Use the [MCP package](../../sdk/typescript/mcp/README.md)
to serve Streamable HTTP.

## Try it offline

From the repository root with Node.js 22.19+ and npm, run the
[table lookup](../../examples/typescript/tables.mjs).

```sh
npm ci
node examples/typescript/tables.mjs
```

Chat and MCP both print `7 pm or 8 pm` for four guests. The example uses
a scripted model and an in-memory client. No API key is needed.

## Share a permission rule

Keep the [first conversation’s tools](README.md) in scope. Add the MCP
package at the same version as Core.

```sh
npm install @agent-inside/mcp
```

```ts
import { createMcpServer } from '@agent-inside/mcp';

const mcp = createMcpServer({ name: 'restaurant', version: '1.0.0', tools });
app.all('/mcp', requireMcpAuth, (c) => {
  const user = c.get('principal');
  return mcp.handle(c.req.raw, {
    context: {},
    allowedTools: user.canViewTables ? ['tables'] : [],
  });
});
```

Your middleware supplies the authenticated user. Bind the lookup to the
[caller's venue](../../sdk/typescript/mcp/README.md#supply-a-service-per-request).

For a [shared catalog](tools.md#share-a-catalog-across-requests), declare
`tables.read` with `definePermissions`. Use your existing session and permission
lookup in Core’s `AgentAuth` for chat. In MCP middleware, pass the same lookup
result to `mcp.handle(request, { context, permissions })` instead of listing
tool names. Keep venue ownership checks in the service. The optional
[Auth package](../../sdk/typescript/auth/README.md#share-one-policy-across-chat-and-mcp)
can handle personal tokens or OAuth.

## Check what the caller can see

An empty grant hides tools from discovery and blocks direct calls. Return
only public fields. For a quote, grant [preview access](tools.md#ask-what-would-change)
separately from execution. For a protected write over MCP, the
[host must collect and consume approval](../../sdk/typescript/mcp/README.md#host-approval).
