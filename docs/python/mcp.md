# Share reads between chat and MCP

Let an external assistant check availability using the same Python function
as in-app chat. The assistant supplies the model. The server uses the
[official Python SDK](https://github.com/modelcontextprotocol/python-sdk)
for stateless Streamable HTTP. Keep [writes and approvals](confirmation.md)
in the app.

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
- The client sees docstrings, parameter schemas, declared output schemas and the entire returned
  value. Select public fields in the lookup. The adapter rejects invalid
  inputs before dispatch and keeps handler exception details private.
- Responses include JSON text and structured content. Older protocol versions
  keep records at the top level and wrap non-object values under `result`.
  For `PublicStock | None`, a missing record becomes `{"result": null}`.
  Check [which fields are public](tools.md#validate-a-read-result) before enabling MCP. Results are limited to 1 MiB.
- Set `allowed_hosts` to your HTTP hostnames including nonstandard ports.
  List trusted browser origins in `allowed_origins` when needed. The default
  limit is 100 tool calls per second per server instance. Configure
  `max_calls_per_second` locally and enforce distributed quotas at your gateway.
