"""Typed operations shared by chat and direct MCP requests."""

import hashlib
import inspect
import json
from enum import StrEnum
from typing import Callable, NamedTuple, get_args, get_type_hints

from ._schema import _matches, _object, _schema
from ._turn import Turn
from ._utils import _invoke, _optional_keyword, _wire


class _Handler(NamedTuple):
    fn: Callable
    project: Callable | None = None
    paginate: bool = False


def _bind_read(fn):
    return _Handler(fn, *getattr(fn, "__agent_read__", ()))


def _describe(handler, kind, versioned):
    fn, project, paginate = handler
    hints = get_type_hints(fn)
    fields, required = {}, []
    parameters = dict(inspect.signature(fn).parameters)
    if "context" in parameters and parameters["context"].kind == inspect.Parameter.KEYWORD_ONLY:
        parameters.pop("context")
    if versioned:
        version = parameters.pop("expected_version", None)
        if version is None or version.kind != version.KEYWORD_ONLY:
            raise TypeError(f"{fn.__name__} must accept keyword-only expected_version")
    for name, param in parameters.items():
        hint = hints.get(name)
        if param.kind not in (param.POSITIONAL_OR_KEYWORD, param.KEYWORD_ONLY):
            raise TypeError(f"{fn.__name__}.{name} must be a keyword")
        if param.default is param.empty:
            required.append(name)
        elif param.default is not None or type(None) not in get_args(hint):
            raise TypeError(f"{fn.__name__}.{name} only supports a nullable None default")
        fields[name] = _schema(hint)
    spec = {"kind": kind, "description": inspect.getdoc(fn) or "", "parameters": _object(fields, required)}
    if kind == "read":
        if project is not None:
            hints = get_type_hints(project)
        if paginate:
            if "cursor" in fields:
                raise TypeError("Use either a native cursor or automatic pagination")
            fields["cursor"] = _schema(str | None)
            spec["description"] += (
                " Pass nextCursor unchanged with identical filters until null. Discard older pages on restart."
            )
    if kind == "read" and "return" in hints:
        spec["outputSchema"] = _schema(hints["return"], result=fn.__name__)
    return spec


def _context_args(fn, context):
    return _optional_keyword(fn, "context", context)


def tool_kind(fn):
    return getattr(fn, "__agent_kind__", "read")


def _availability(fn):
    enabled = getattr(fn, "__agent_enabled__", True)
    if type(enabled) is not bool and not callable(enabled):
        raise TypeError("Expected enabled to be a boolean or predicate")
    return enabled


def _mark(fn, kind, enabled):
    if getattr(fn, "__agent_kind__", kind) != kind:
        raise TypeError("Choose one tool role per function")
    fn.__agent_kind__ = kind
    fn.__agent_enabled__ = enabled


def _page(value, cursor):
    from ._turn import page_result

    source = _wire(value)
    raw = source.encode()
    if not cursor and len(raw) <= 8192:
        return value
    version = hashlib.sha256(raw).hexdigest()
    return json.loads(page_result(source, version, cursor))


class ToolKind(StrEnum):
    """Choose a read, an approved write, or a draft returned without execution."""

    READ = "read"
    ACTION = "action"
    PROPOSAL = "proposal"


_AUTO = object()


def tool(*, kind: ToolKind, enabled=True, preview=None, preview_enabled=_AUTO, to_model_output=None, paginate=False):
    """Declare a tool role and access policy. Action previews are shared in chat by default. Pass preview_enabled=False for confirmation only."""
    kind = ToolKind(kind)
    if preview is None and preview_enabled is _AUTO:
        preview_enabled = False
    if kind != ToolKind.ACTION and (preview is not None or preview_enabled is not False):
        raise TypeError("Only actions support preview")
    if type(paginate) is not bool or (paginate and kind != ToolKind.READ):
        raise TypeError("Only reads support pagination")
    if to_model_output is not None and (not callable(to_model_output) or kind == ToolKind.PROPOSAL):
        raise TypeError("Invalid projection")
    if preview is None and preview_enabled is not False:
        raise TypeError("Exposing a preview requires a preview function")
    if (preview is not None and not callable(preview)) or not (
        preview_enabled is _AUTO or callable(preview_enabled) or type(preview_enabled) is bool
    ):
        raise TypeError("Invalid preview policy")

    def decorate(fn):
        _mark(fn, kind.value, enabled)
        if kind == ToolKind.READ:
            fn.__agent_read__ = (to_model_output, paginate)
        elif kind == ToolKind.ACTION:
            fn.__agent_projection__ = to_model_output
            fn.__agent_preview__ = (preview, preview_enabled) if preview is not None else None
        return fn

    return decorate


class Operations:
    def __init__(self, tools, *, approve=None, contract_version=None):
        if contract_version is not None and (not isinstance(contract_version, str) or not contract_version.strip()):
            raise ValueError("Expected a nonempty contract version")
        self.versioned = contract_version is not None
        self._approve = approve
        self._enabled = {}
        self._previews = {}
        self._preview_reads = set()
        self._chat_previews = {}
        self._handlers = {}
        self.specs = {}
        catalog = []
        for fn in tools:
            kind = tool_kind(fn)
            name = fn.__name__
            if name in self._handlers:
                raise ValueError(f"Duplicate tool: {name}")
            enabled = _availability(fn)
            self._enabled[name] = (enabled,)
            versioned = kind == "action" and self.versioned
            bound = _bind_read(fn) if kind == "read" else _Handler(fn, getattr(fn, "__agent_projection__", None))
            tool = _describe(bound, kind, versioned)
            preview = getattr(fn, "__agent_preview__", None)
            if preview:
                if tool_kind(preview[0]) != "read":
                    raise TypeError("A preview must be a read")
                if not versioned:
                    raise TypeError("A previewed action requires contract_version")
                handler, visible = preview
                # The action owns the input schema. The preview only needs
                # to accept those same arguments, including explicit defaults.
                inspect.signature(handler).bind(**tool["parameters"]["properties"], **_context_args(handler, None))
                self._previews[name] = handler
                if visible is not False:
                    if visible is _AUTO:
                        key = ("preview_" + name)[:64]
                        visible = enabled
                        self._chat_previews[key] = name
                    else:
                        key = handler.__name__
                    if key == name or key in self._handlers:
                        raise ValueError(f"Duplicate tool: {key}")
                    self._preview_reads.add(key)
                    self._enabled[key] = (visible, _availability(handler))
                    bound_preview = _bind_read(handler)
                    if bound_preview.paginate:
                        raise TypeError("A public preview cannot use paginate")
                    if bound_preview.project is not None:
                        raise TypeError("A public preview cannot use to_model_output")
                    self._handlers[key] = bound_preview
                    self.specs[key] = {
                        "kind": "read",
                        "parameters": tool["parameters"],
                        "description": f"Preview without applying changes. {tool['description']}",
                    }
                    catalog.append({"name": key, "kind": "read", "parameters": tool["parameters"]})
            self.specs[name] = tool
            self._handlers[name] = bound
            entry = {"name": name, "kind": kind, "parameters": tool["parameters"]}
            if versioned:
                entry["contractVersion"] = contract_version
            catalog.append(entry)
        self.has_actions = any(item["kind"] == "action" for item in catalog)
        self.catalog = {item["name"]: item for item in catalog}

    def mcp_specs(self):
        return ((key, spec) for key, spec in self.specs.items() if key not in self._chat_previews)

    def chat_specs(self, names):
        offered = {name: self.specs[name].copy() for name in names}
        for key, action in self._chat_previews.items():
            if key in offered and action in offered:
                offered[key]["description"] += f" For explicit change requests, call {action} directly."
                offered[action]["description"] += (
                    " Includes preview and required confirmation. No prior preview call is needed."
                )
        return offered

    def paginated(self, name):
        return self._handlers[name].paginate

    def arguments(self, name, args):
        # Only function parameters have defaults. Omitted TypedDict keys stay absent.
        fields = self.specs[name]["parameters"]
        values = args.copy()
        for key in fields["properties"].keys() - set(fields["required"]):
            values.setdefault(key, None)
        return values

    async def allowed(self, name, context):
        for check in self._enabled.get(name, (False,)):
            allowed = check if type(check) is bool else await _invoke(check, context)
            if allowed is not True:
                return False
        return True

    async def require(self, name, context):
        if not await self.allowed(name, context):
            raise PermissionError("Tool unavailable")

    async def read(self, name, args, context):
        await self.require(name, context)
        fn, project, paginate = self._handlers[name]
        if paginate:
            args = args.copy()
            cursor = args.pop("cursor", None)
            if cursor is not None and len(cursor) > 96:
                raise ValueError("Invalid cursor")
        value = await _invoke(fn, **args, **_context_args(fn, context))
        if project is not None:
            value = await _invoke(project, value, **_context_args(project, context))
        schema = self.specs[name].get("outputSchema")
        if schema and not _matches(schema, value):
            raise ValueError("Invalid read result")
        if name in self._preview_reads:
            return json.loads(Turn.public_preview(_wire(value)))
        return _page(value, cursor) if paginate else value

    async def action_step(self, request, journal, operation, question, context):
        if "preview" in request:
            call = request["preview"]
            name = call["name"]
            await self.require(name, context)
            fn = self._previews.get(name)
            if fn:
                return await _invoke(fn, **call["args"], **_context_args(fn, context))
            return await _invoke(journal.preview, name, call["args"])
        if "approve" in request:
            call = request["approve"]
            await self.require(call["name"], context)
            if self._approve is None:
                return False
            private = _context_args(self._approve, context)
            if "pending" in request:
                return await _invoke(self._approve, request["pending"], **private)
            return await _invoke(self._approve, call["name"], call["args"], **private) is True
        if "claim" in request:
            claim = request["claim"]
            await self.require((claim if operation is None else claim["call"])["name"], context)
            if operation is None:
                return await _invoke(journal.claim, question, claim) is True
            claimed = await _invoke(journal.claim, claim)
            return claimed if "contractVersion" in claim else claimed is True
        if "reconcile" in request:
            name = request["reconcile"]["name"]
            await self.require(name, context)
            receipt = await _invoke(journal.reconcile, request["reconcile"])
            if isinstance(receipt, dict) and receipt.get("status") == "completed" and "text" in receipt:
                return {**receipt, "text": await self._public_receipt(name, receipt["text"], context)}
            return receipt
        (call,) = request["execute"]
        name = call["name"]
        await self.require(name, context)
        fn = self._handlers[name].fn
        private = _context_args(fn, context)
        if "expectedVersion" in request:
            private["expected_version"] = request["expectedVersion"]
        result = await _invoke(fn, **call["args"], **private)
        if "expectedVersion" in request and isinstance(result, dict) and result == {"status": "version_conflict"}:
            return result
        return [await self._public_receipt(name, result, context)]

    async def _public_receipt(self, name, result, context):
        project = self._handlers[name].project
        if project is not None:
            result = await _invoke(project, result, **_context_args(project, context))
            if not isinstance(result, str):
                raise TypeError("Expected a public receipt string")
        return result
