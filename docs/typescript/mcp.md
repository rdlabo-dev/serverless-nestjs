# Share reads between chat and MCP

Let an external assistant check availability using the same tool as in-app
chat. The assistant supplies the model. Use the [MCP package](../../sdk/typescript/mcp/README.md)
to serve Streamable HTTP.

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

Use the same `enabled` predicate in chat and MCP. Pass trusted context from
your middleware and keep venue ownership checks in the service. For bearer
tokens, [declare OAuth scopes](../../sdk/typescript/auth/README.md#share-one-policy-across-chat-and-mcp)
once on the shared catalog.

## Check what the caller can see

An empty grant hides tools from discovery and blocks direct calls. Return
only public fields. For a quote, grant [preview access](tools.md#ask-what-would-change)
separately from execution. For a protected write over MCP, the
[host must collect and consume approval](../../sdk/typescript/mcp/README.md#host-approval).
