# Share tools between chat and MCP

Let an external assistant check availability using the same Python function
as in-app chat. The assistant supplies the model. The server uses the
[official Python SDK](https://github.com/modelcontextprotocol/python-sdk)
for stateless Streamable HTTP. For updates, [offer a versioned action](#offer-a-change). The app controls [approval and commit](confirmation.md).

## Try it offline

Use CPython 3.12+ on Linux (x86_64, arm64), macOS arm64 or Windows x86_64. From the repository root, run

```sh
# From the repository root with Rust installed
python -m pip install './sdk/python[mcp]'
python -I examples/python/shared.py
```

The [example](../../examples/python/shared.py) uses the official MCP client
in memory. Both chat and MCP print `7 pm or 8 pm`. No sockets or API keys
are needed. For a live Chat Completions model, install `[chat,mcp]`.

## Share a permission rule

Bind the venue to the authenticated caller. Use the current membership
and the credential's scopes from your authentication layer. Neither value
comes from model arguments or MCP request metadata.

```python
from agent_inside import Agent, authorized_tools
from agent_inside.mcp import create_mcp_server

def tools_for(principal):
    def tables(guests: int) -> list[str]:
        """Find tables tonight"""
        if guests < 1:
            raise ValueError("Expected at least one guest")
        return principal.venue.find_tables(guests)

    return authorized_tools({tables: ["tables.read"]},
                            current=principal.permissions, scopes=principal.scopes)

def chat(model, principal):
    return Agent(model, tools=tools_for(principal))

app = create_mcp_server(
    "restaurant", allowed_hosts=["booking.example.com"],
    tools=lambda request: tools_for(request.state.user),
)
```

Run the returned ASGI app with lifespan enabled. Protect `/mcp` with your
authentication middleware. Verify credentials and load the current user,
tenant, permissions and scopes into `request.state.user` on every request.
Reject unauthenticated requests before dispatch. For a mounted app, run
`app.router.lifespan_context(app)` in the parent lifespan.

## Check what the caller can see

- `tools(request)` may be synchronous or async. Return only authorized,
  side-effect-free functions. An empty list hides every read. Listing
  and calling both resolve the catalog again, including calls by name.
- `authorized_tools` requires every permission in both grants. If the host
  already filters functions, return its list directly. Keep object-level
  checks in the service. Do not register write handlers as reads.
- The client sees docstrings, parameter schemas, declared output schemas and the
  [public result](tools.md#select-public-fields). Select public fields in the lookup. The adapter rejects invalid
  inputs before dispatch and keeps handler exception details private.
- Responses include JSON text and structured content. Older protocol versions
  keep records at the top level and wrap non-object values under `result`.
  For `PublicStock | None`, a missing record becomes `{"result": null}`.
  Check [which fields are public](tools.md#validate-a-read-result) before enabling MCP. Results are limited to 1 MiB.
- Set `allowed_hosts` to your HTTP hostnames including nonstandard ports.
  List trusted browser origins in `allowed_origins` when needed. The default
  limit is 100 tool calls per second per server instance. Configure
  `max_calls_per_second` locally and enforce distributed quotas at your gateway.


## Offer a change

Use the same [agent and preview](tools.md#preview-a-change) as chat.
This server expects middleware to authenticate the request and provide
a trusted operation ID, a journal and request-scoped services.

```python
from agent_inside.mcp import create_mcp_server

def booking_server(agent):
    def operation(request, name, args):
        ctx = request.state.booking
        return ctx.operation_id, ctx.journal

    return create_mcp_server(
        "booking", tools=agent, allowed_hosts=["booking.example.com"],
        context=lambda request: request.state.booking, operation=operation,
    )
```

With no `operation` resolver the adapter hides writes. Only versioned
actions are eligible. A direct call bypasses model inference. The resolver
must bind a stable business ID and durable journal to the authenticated
tenant, user and intended operation. Reuse them across retries, but never
derive identity from model arguments. Keep outstanding operations on the
original transport. A different call with the same ID conflicts.

On `confirmation_required`, review the private pending record in the app.
Clients supporting form elicitation can request a recheck. Their response
cannot grant approval. Other clients can call again with the same arguments.
The app must verify and atomically claim the [exact approval](confirmation.md#resume-the-operation).
Only status crosses MCP. On a lost response, the server attempts receipt
reconciliation and a later call can resume it. For `outcome_unknown`, keep
the original ID and check the business record. Never start a second write.
For `thread_conflict`, stop and check the operation binding. A confirmed
`not_executed` requires a fresh operation.

## Resources and prompts

Pass `title`, `description`, `website_url`, `icons` and `instructions` to
`create_mcp_server` for server information. Use
`tool_metadata={"tables": {"title": "Table availability"}}` for a tool.
Only `title`, `icons` and `_meta` may decorate visible tools.

Reuse the installed MCP SDK's async callbacks for `on_list_resources`,
`on_list_resource_templates`, `on_read_resource`, `on_list_prompts`,
`on_get_prompt` and `on_completion`. Each receives the SDK request context
and parameters. Check the authenticated principal in each callback,
including direct reads and prompt requests. Tool grants do not authorize
resource or prompt access. See the [offline server example](../../sdk/python/tests/test_mcp.py).
