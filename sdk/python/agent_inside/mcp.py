"""Serve request-scoped Python tools over MCP Streamable HTTP."""

import json
import re
from collections import deque
from time import monotonic

from mcp import MCPError, types
from mcp.server import Server
from mcp.server.transport_security import TransportSecuritySettings
from mcp_types.version import MODERN_PROTOCOL_VERSIONS

from . import Agent, _invoke, _wire
from ._turn import Turn, accepts_arguments

_ACTION_OUTPUT = {
    "type": "object",
    "required": ["status"],
    "additionalProperties": False,
    "properties": {
        "status": {
            "type": "string",
            "enum": [
                "completed",
                "confirmation_required",
                "outcome_unknown",
                "not_executed",
                "thread_conflict",
                "cancelled",
            ],
        }
    },
}


def _approval_check():
    return types.InputRequiredResult(
        input_requests={
            "approval": types.ElicitRequest(
                params=types.ElicitRequestFormParams(
                    message="Review the change in the app, then check for approval.",
                    requested_schema={
                        "type": "object",
                        "properties": {"recheck": {"type": "boolean", "title": "Check for approval in the app"}},
                        "required": ["recheck"],
                    },
                )
            )
        }
    )


def _output_schema(ctx, output):
    if not output or ctx.protocol_version in MODERN_PROTOCOL_VERSIONS or output.get("type") == "object":
        return output

    # Older clients receive records directly, and all other values under result.
    def wrapped(item):
        return {"type": "object", "properties": {"result": item}, "required": ["result"]}

    if "anyOf" in output:
        return {
            "type": "object",
            "anyOf": [item if item.get("type") == "object" else wrapped(item) for item in output["anyOf"]],
        }
    return wrapped(output)


def _error(message):
    return types.CallToolResult(is_error=True, content=[types.TextContent(type="text", text=message)])


async def _direct(agent, name, args, context, operation, journal):
    """MCP supplies a validated call directly. Only the host can grant approval."""
    catalog = _wire([agent._catalog[name]])
    call = _wire({"name": name, "args": args})

    async def begin():
        turn = Turn(1, catalog)
        saved = await _invoke(journal.load)
        return turn, json.loads(turn.begin_action(operation, call, _wire(saved)))

    turn, request = await begin()
    dispatched = False
    while True:
        if "complete" in request:
            return "completed"
        if "stop" in request:
            if "pending" in request and await _invoke(journal.pending, request["pending"]) is not True:
                return "thread_conflict"
            if dispatched and request["stop"] == "thread_conflict":
                return "outcome_unknown"
            return request["stop"]
        reconciling = "reconcile" in request
        dispatched = dispatched or "execute" in request or reconciling
        try:
            reply = await agent._action_step(request, journal, operation, None, context)
            request = json.loads(turn.step(_wire({"value": reply})))
        except Exception:
            if not dispatched:
                raise
            if reconciling:
                return "outcome_unknown"
            # Only a durable matching claim may enter reconciliation.
            # Never replay approval or execution after a lost response.
            try:
                turn, request = await begin()
            except Exception:
                return "outcome_unknown"
            if "reconcile" not in request:
                return "outcome_unknown"


def create_mcp_server(
    name,
    *,
    tools,
    allowed_hosts,
    allowed_origins=(),
    version="",
    max_calls_per_second=100,
    context=None,
    operation=None,
    tool_metadata=None,
    title=None,
    description=None,
    instructions=None,
    website_url=None,
    icons=None,
    on_list_resources=None,
    on_list_resource_templates=None,
    on_read_resource=None,
    on_list_prompts=None,
    on_get_prompt=None,
    on_completion=None,
):
    """Return an ASGI app at /mcp. Pass an Agent or a request-scoped catalog resolver."""
    security = TransportSecuritySettings(allowed_hosts=allowed_hosts, allowed_origins=allowed_origins)
    if type(max_calls_per_second) is not int or max_calls_per_second < 1:
        raise ValueError("Expected a positive call limit")
    calls = deque()
    metadata = {}
    for key, item in (tool_metadata or {}).items():
        if set(item) - {"title", "icons", "_meta"}:
            raise ValueError("Only title, icons and _meta may decorate a tool")
        metadata[key] = dict(item)

    async def catalog(ctx, selected=None):
        # A list response never grants access. Resolve the host context on each call.
        entries = {}
        try:
            private = await _invoke(context, ctx.request) if context else None
            source = tools if isinstance(tools, Agent) else await _invoke(tools, ctx.request)
            agent = source if isinstance(source, Agent) else Agent(None, tools=source)
            for key, spec in agent._tools.items():
                if selected is not None and key != selected:
                    continue
                if spec["kind"] == "action" and (operation is None or not agent._versioned):
                    continue
                if not await agent._allowed(key, private):
                    continue
                if not re.fullmatch(r"[A-Za-z0-9._-]{1,128}", key):
                    raise ValueError("Invalid MCP tool name")
                entries[key] = (agent, private, spec)
        except Exception:
            raise MCPError(types.INTERNAL_ERROR, "Tool catalog unavailable") from None
        return entries

    async def list_tools(ctx, params):
        offered = []
        for key, (agent, _, spec) in (await catalog(ctx)).items():
            read = spec["kind"] != "action"
            output = spec.get("outputSchema") if read else _ACTION_OUTPUT
            if output and getattr(agent._handlers[key], "__agent_read__", (None, False))[1]:
                output = {
                    "anyOf": [
                        *output.get("anyOf", [output]),
                        {
                            "type": "object",
                            "required": ["text", "nextCursor", "restarted"],
                            "properties": {
                                "text": {"type": "string"},
                                "nextCursor": {"type": ["string", "null"]},
                                "restarted": {"type": "boolean"},
                            },
                            "additionalProperties": False,
                        },
                    ]
                }
            output = _output_schema(ctx, output)
            offered.append(
                types.Tool(
                    name=key,
                    description=spec["description"],
                    input_schema=spec["parameters"],
                    output_schema=output,
                    **metadata.get(key, {}),
                    annotations=types.ToolAnnotations(read_only_hint=read),
                )
            )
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
            agent, private, spec = entry
            if not accepts_arguments(_wire(spec["parameters"]), _wire(args)):
                return _error("Invalid arguments")
            for key in spec["parameters"]["properties"].keys() - set(spec["parameters"]["required"]):
                args.setdefault(key, None)
            failed = False
            if spec["kind"] == "action":
                responses = params.input_responses
                if responses is not None:
                    approval = responses.get("approval")
                    if (
                        not isinstance(approval, types.ElicitResult)
                        or approval.action != "accept"
                        or (approval.content or {}).get("recheck") is not True
                    ):
                        return _error("Approval check cancelled")
                op, journal = await _invoke(operation, ctx.request, params.name, json.loads(_wire(args)))
                status = await _direct(agent, params.name, args, private, op, journal)
                caps = ctx.session.client_capabilities
                if (
                    status == "confirmation_required"
                    and responses is None
                    and ctx.protocol_version in MODERN_PROTOCOL_VERSIONS
                    and caps
                    and caps.elicitation
                    and caps.elicitation.form is not None
                ):
                    return _approval_check()
                data = {"status": status}
                failed = status not in ("completed", "confirmation_required")
            elif spec["kind"] == "proposal":
                await agent._require(params.name, private)
                data = {"proposal": {"name": params.name, "args": args}}
            else:
                data = await agent._read(params.name, args, private)
            if ctx.protocol_version not in MODERN_PROTOCOL_VERSIONS and not isinstance(data, dict):
                data = {"result": data}
            text = _wire(data)
            result = types.CallToolResult(
                is_error=failed,
                content=[types.TextContent(type="text", text=text)],
                structured_content=json.loads(text),
            )
            if len(result.model_dump_json(by_alias=True).encode()) > 1024 * 1024:
                return _error("Result too large")
            return result
        except Exception:
            return _error("Tool failed")

    # No Python parameter maps to a transport header. Avoid a second tools/list
    # and permission lookup during the SDK's Mcp-Param header check.
    server = Server(
        name,
        version=version,
        title=title,
        description=description,
        instructions=instructions,
        icons=icons,
        website_url=website_url,
        on_list_tools=list_tools,
        on_call_tool=call_tool,
        on_list_resources=on_list_resources,
        on_list_resource_templates=on_list_resource_templates,
        on_read_resource=on_read_resource,
        on_list_prompts=on_list_prompts,
        on_get_prompt=on_get_prompt,
        on_completion=on_completion,
        get_tool_input_schema=lambda name: {},
    )
    return server.streamable_http_app(stateless_http=True, json_response=True, transport_security=security)
