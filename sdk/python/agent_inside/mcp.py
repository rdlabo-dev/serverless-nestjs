"""Serve request-scoped Python reads over MCP Streamable HTTP."""
import json
import re
from collections import deque
from time import monotonic

from mcp import MCPError, types
from mcp.server import Server
from mcp.server.transport_security import TransportSecuritySettings
from mcp_types.version import MODERN_PROTOCOL_VERSIONS

from . import _describe, _invoke, _read, _wire
from ._turn import accepts_arguments


def _output_schema(ctx, output):
    if not output or ctx.protocol_version in MODERN_PROTOCOL_VERSIONS or output.get("type") == "object":
        return output
    # Older clients receive records directly, and all other values under result.
    def wrapped(item):
        return {"type": "object", "properties": {"result": item}, "required": ["result"]}

    if "anyOf" in output:
        return {"type": "object", "anyOf": [
            item if item.get("type") == "object" else wrapped(item) for item in output["anyOf"]
        ]}
    return wrapped(output)


def _error(message):
    return types.CallToolResult(is_error=True, content=[types.TextContent(type="text", text=message)])


def create_mcp_server(name, *, tools, allowed_hosts, allowed_origins=(), version="", max_calls_per_second=100):
    """Return an ASGI app at /mcp. tools(request) selects authorized reads on each list and call."""
    security = TransportSecuritySettings(allowed_hosts=allowed_hosts, allowed_origins=allowed_origins)
    if type(max_calls_per_second) is not int or max_calls_per_second < 1:
        raise ValueError("Expected a positive call limit")
    calls = deque()

    async def catalog(ctx, selected=None):
        # A list response never grants access. Rebind services and check grants even for direct calls.
        reads = {}
        try:
            for fn in await _invoke(tools, ctx.request):
                key = fn.__name__
                if key in reads or not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", key):
                    raise ValueError("Expected unique MCP tool names")
                if selected is None or selected == key:
                    reads[key] = (fn, _describe(fn, "read"))
        except Exception:
            raise MCPError(types.INTERNAL_ERROR, "Tool catalog unavailable") from None
        return reads

    async def list_tools(ctx, params):
        offered = []
        for key, (_, read) in (await catalog(ctx)).items():
            output = _output_schema(ctx, read.get("outputSchema"))
            offered.append(types.Tool(name=key, description=read["description"], input_schema=read["parameters"],
                                      output_schema=output, annotations=types.ToolAnnotations(read_only_hint=True)))
        return types.ListToolsResult(tools=offered)

    async def call_tool(ctx, params):
        entry = (await catalog(ctx, params.name)).get(params.name)
        if entry is None:
            raise MCPError(types.INVALID_PARAMS, "Unknown tool")
        now = monotonic()
        while calls and calls[0] <= now - 1:
            calls.popleft()
        if len(calls) >= max_calls_per_second:
            return _error("Rate limit exceeded")
        calls.append(now)
        try:
            args = params.arguments or {}
            fn, read = entry
            if not accepts_arguments(_wire(read["parameters"]), _wire(args)):
                return _error("Invalid arguments")
            data = await _read(fn, read, args)
            if ctx.protocol_version not in MODERN_PROTOCOL_VERSIONS and not isinstance(data, dict):
                data = {"result": data}
            text = _wire(data)
            result = types.CallToolResult(content=[types.TextContent(type="text", text=text)],
                                          structured_content=json.loads(text))
            if len(result.model_dump_json(by_alias=True).encode()) > 1024 * 1024:
                return _error("Result too large")
            return result
        except Exception:
            return _error("Tool failed")

    # No Python parameter maps to a transport header. Avoid a second tools/list
    # and permission lookup during the SDK's Mcp-Param header check.
    server = Server(name, version=version, on_list_tools=list_tools, on_call_tool=call_tool,
                    get_tool_input_schema=lambda name: {})
    return server.streamable_http_app(stateless_http=True, json_response=True, transport_security=security)
