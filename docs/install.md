# Install JavaScript and TypeScript packages

These examples use the 0.2.0 API. If your registry still serves 0.1.0,
[run the offline examples from the checkout](../README.md#try-it-offline).
For an existing deployment, follow the [upgrade order](tool-migration.md#upgrade-order-from-010).

Install only the packages you use. Auth, MCP, NestJS and OpenTelemetry
require the same exact version of Core. For a direct Chat Completions
connection or a custom provider, start with Core alone.

```sh
npm install @agent-inside/core
```

| Entry point | Agent Inside packages | Additional dependencies |
| --- | --- | --- |
| [Chat Completions](providers/chat-completions.md) or a custom provider | [Core](../sdk/typescript/core/) | None |
| Workers AI | Core | `zod@^4.5.4` |
| Chat with AI SDK models | Core | `ai@^6.0.191 zod@^4.5.4` |
| MCP only | Core, [MCP](../sdk/typescript/mcp/) | `zod@^4.5.4` |
| Chat and MCP | Core, MCP | `zod@^4.5.4`, plus `ai@^6.0.191` for SDK models |
| Shared permissions with your own login | Core, MCP | `zod@^4.5.4` and [your existing login](#reuse-an-existing-login-and-permissions) |
| Built-in personal tokens or OAuth integration | Add [Auth](../sdk/typescript/auth/) | See the [auth guide](../sdk/typescript/auth/) |
| NestJS injection | Core, [NestJS](../sdk/typescript/nestjs/) | `@nestjs/common@^12.0.0`, plus peers for your provider |
| OpenTelemetry | Core, [OTel](../sdk/typescript/otel/) | `@opentelemetry/api@^1.10.0` |

For an offline chat in another project, install Core, the AI SDK and Zod. Copy `examples/typescript/example.mjs` and `examples/typescript/support/`
from this checkout, preserving the paths. Run `node examples/typescript/example.mjs red`
and expect `red: 12 bottles`. With the same dependencies, copy and run
[`history.mjs`](../examples/typescript/history.mjs) or [`approval.mjs`](../examples/typescript/approval.mjs)
under `examples/typescript/`. For approval and the [restart walkthrough](conversations.md#persist-a-conversation),
also copy `examples/typescript/file-threads.mjs`.

To run the authenticated example in another project, copy `examples/typescript/shared.mjs`
and `examples/typescript/support/` into the same paths there. The MCP client is a demo dependency.

```sh
npm install @agent-inside/core @agent-inside/mcp @agent-inside/auth \
  'ai@^6.0.191' 'zod@^4.5.4' @modelcontextprotocol/client@2.5.0
node examples/typescript/shared.mjs shortage
```

Copy `examples/typescript/playground.mjs` as well for `node examples/typescript/playground.mjs --shared shortage`.

Check [provider dependencies](providers/README.md)
when selecting a model connection. See the [public API boundary](README.md#public-api-boundary)
before choosing a lower-level entry point.

Already using the AI SDK? [Start with one model](providers/README.md#ai-sdk)
for routing, generation and review. For a server with signed-in users,
[bind each conversation to its owner](http.md#share-one-agent) before
accepting thread IDs from clients.

## Choose a provider

Import `createAgent` from `@agent-inside/core` for Workers AI and custom transports.
For AI SDK models, including OpenRouter and Vercel, import `createAgent` from
`@agent-inside/core/ai-sdk`.
All connections use the same tools and thread methods. The first three include Jev for classification and
review, plus three model tiers. Follow one guide for credentials and setup.

| Connection                                      | Provider                                            |
| ----------------------------------------------- | --------------------------------------------------- |
| [OpenRouter](providers/openrouter.md)            | `openRouter(key)`                                   |
| [Vercel AI Gateway](providers/vercel.md)         | `vercelGateway(key)`                                |
| [Cloudflare Workers AI](providers/cloudflare.md) | `workersProvider(env.AI, env.GATEWAY_ID)`           |
| [Your AI SDK models](providers/README.md#ai-sdk)  | `aiSdk(model)` or `{ models, jev }` |

For portable tools, declare a `ToolKind`. To connect a model or
omit the AI SDK dependency, see [provider capabilities](providers/README.md).

## One stock lookup, two ways to use it

Run `npm run example:shared` after [setting up the examples](../README.md#try-it-offline). The [authenticated example](../examples/typescript/shared.mjs)
registers the same [inventory tools](../examples/typescript/support/staff-tools.mjs) for chat
and MCP. A signed-in user and a read-only token both get the same count.

In your app, derive the chat principal from your login session and forward
the original bearer token to `mcp.handle(request)`. [Configure Auth](../sdk/typescript/auth/README.md#define-your-policy)
with your HTTPS endpoint and durable token store. Both paths check current
permissions. A token can only narrow access.

### Reuse an existing login and permissions

You can share protected tools across chat and MCP without installing
`@agent-inside/auth`. Declare your own permission names with `definePermissions`.
For example, a notes app can use `notes.read` and keep its existing user IDs.
Implement Core's `AgentAuth` with your session and permission lookup. For MCP,
create the server without `auth`, authenticate each request in your middleware
and pass the same lookup result to `mcp.handle(request, { context, permissions })`.
Keep document ownership checks in the service. The [MCP guide](../sdk/typescript/mcp/README.md#connect-a-route)
also shows how to grant access by tool name.
