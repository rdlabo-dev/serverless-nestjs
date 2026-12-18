"""Typed operations shared by chat and direct MCP requests."""

import hashlib
import inspect
import json
import math
from copy import deepcopy
from types import UnionType
from typing import (
    Callable,
    Literal,
    NamedTuple,
    NotRequired,
    Required,
    Union,
    get_args,
    get_origin,
    get_type_hints,
    is_typeddict,
)

from ._turn import Turn
from ._turn import accepts_arguments as _accepts
from ._turn import visible_tools as _visible_tools
from ._utils import _invoke, _wire

_TYPES = {str: "string", int: "integer", bool: "boolean"}


def _object(fields, required):
    return {"type": "object", "properties": fields, "required": required, "additionalProperties": False}


def _schema(hint, parents=(), result=None):
    if result and hint is float:
        return {"type": "number"}
    if hint is type(None):
        return {"type": "null"}
    if hint in _TYPES:
        return {"type": _TYPES[hint]}
    origin, args = get_origin(hint), get_args(hint)
    if result and origin is dict and len(args) == 2 and args[0] is str:
        return {"type": "object", "additionalProperties": _schema(args[1], parents, result + ".*")}
    if origin is list and len(args) == 1:
        return {"type": "array", "items": _schema(args[0], parents, result and result + "[]")}
    if origin is Literal and args and type(args[0]) in _TYPES and all(type(v) is type(args[0]) for v in args):
        return {"type": _TYPES[type(args[0])], "enum": list(args)}
    if origin in (Union, UnionType) and len(args) == 2 and type(None) in args:
        inner = next(arg for arg in args if arg is not type(None))
        return {"anyOf": [_schema(inner, parents, result), {"type": "null"}]}
    if is_typeddict(hint) and hint not in parents:
        fields, required = {}, []
        for name, field_type in get_type_hints(hint, include_extras=True).items():
            marker = get_origin(field_type)
            if marker is Required or (marker is not NotRequired and name in hint.__required_keys__):
                required.append(name)
            if marker in (Required, NotRequired):
                (field_type,) = get_args(field_type)
            fields[name] = _schema(field_type, (*parents, hint), result and f"{result}.{name}")
        return _object(fields, required)
    if result:
        raise TypeError(
            f"Unsupported read result {result}: {hint!r}. Use a TypedDict for public fields "
            "or dict[str, T] for a collection of public values with a supported type."
        )
    raise TypeError(f"Unsupported tool parameter: {hint!r}")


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
    param = inspect.signature(fn).parameters.get("context")
    return {"context": context} if param and param.kind == param.KEYWORD_ONLY else {}


def read(*, to_model_output=None, paginate=False):
    """Project a private return value before validation, paging and disclosure."""

    def decorate(fn):
        if type(paginate) is not bool or (to_model_output is not None and not callable(to_model_output)):
            raise TypeError("Invalid read policy")
        fn.__agent_read__ = (to_model_output, paginate)
        return fn

    return decorate


def _page(value, cursor):
    from ._turn import page_result

    source = _wire(value)
    raw = source.encode()
    if not cursor and len(raw) <= 8192:
        return value
    version = hashlib.sha256(raw).hexdigest()
    return json.loads(page_result(source, version, cursor))


def action(*, preview=None, preview_enabled=False, to_model_output=None):
    """Share a private approval preview. Explicitly permit a public preview read."""

    def decorate(fn):
        if preview is None and preview_enabled is not False:
            raise TypeError("Exposing a preview requires a preview function")
        if (preview is not None and not callable(preview)) or not (
            callable(preview_enabled) or type(preview_enabled) is bool
        ):
            raise TypeError("Invalid preview policy")
        if to_model_output is not None and not callable(to_model_output):
            raise TypeError("Invalid projection")
        fn.__agent_projection__ = to_model_output
        fn.__agent_preview__ = (preview, preview_enabled) if preview is not None else None
        return fn

    return decorate


def _matches(schema, value):
    return _portable(value, output=True) and _accepts(_wire(schema), _wire(value), output=True)


def _portable(value, *, output=False):
    # JSON erases distinctions such as IntEnum versus int and tuple versus list.
    if type(value) is list:
        return all(_portable(item, output=output) for item in value)
    if type(value) is dict:
        return all(type(k) is str and _portable(v, output=output) for k, v in value.items())
    # Reject before JSON parsing can round a large integer into a valid float.
    if output and type(value) is int:
        return abs(value) < 2**53
    if output and type(value) is float:
        return math.isfinite(value)
    return value is None or type(value) in _TYPES


async def _cancel_record(journal, record):
    return await _invoke(journal.cancel, deepcopy(record), deepcopy({**record, "state": "cancelled"})) is True


def authorized_tools(requirements, *, current, scopes):
    """Select functions requiring grants in both current membership and credential scopes."""
    catalog = [{"name": fn.__name__, "permissions": permissions} for fn, permissions in requirements.items()]
    visible = set(json.loads(_visible_tools(_wire(dict(catalog=catalog, current=current, scopes=scopes)))))
    return [fn for fn in requirements if fn.__name__ in visible]


class Operations:
    def __init__(self, tools, *, actions=(), proposals=(), approve=None, contract_version=None, enabled=None):
        if contract_version is not None and (not isinstance(contract_version, str) or not contract_version.strip()):
            raise ValueError("Expected a nonempty contract version")
        self.versioned = contract_version is not None
        self._approve = approve
        self._enabled = enabled
        self._previews = {}
        self._preview_reads = {}
        self._handlers = {}
        self.specs = {}
        catalog = []
        for kind, functions in (("read", tools), ("action", actions), ("proposal", proposals)):
            for fn in functions:
                name = fn.__name__
                if name in self._handlers:
                    raise ValueError(f"Duplicate tool: {name}")
                versioned = kind == "action" and self.versioned
                if hasattr(fn, "__agent_projection__") and kind != "action":
                    raise TypeError("Register actions in actions")
                if hasattr(fn, "__agent_read__") and kind != "read":
                    raise TypeError("Read policies require a read")
                bound = _bind_read(fn) if kind == "read" else _Handler(fn, getattr(fn, "__agent_projection__", None))
                tool = _describe(bound, kind, versioned)
                preview = getattr(fn, "__agent_preview__", None)
                if preview:
                    if not versioned:
                        raise TypeError("Register a previewed action in actions with contract_version")
                    handler, visible = preview
                    # The action owns the input schema. The preview only needs
                    # to accept those same arguments, including explicit defaults.
                    inspect.signature(handler).bind(**tool["parameters"]["properties"], **_context_args(handler, None))
                    self._previews[name] = handler
                    if visible is not False:
                        key = "preview_" + name
                        if key in self._handlers:
                            raise ValueError(f"Duplicate tool: {key}")
                        self._preview_reads[key] = visible
                        self._handlers[key] = _bind_read(handler)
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
                    entry.update(contractVersion=contract_version, capabilities={"approval": True, "preview": True})
                catalog.append(entry)
        self.has_actions = any(item["kind"] == "action" for item in catalog)
        self.catalog = {item["name"]: item for item in catalog}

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
        if self._enabled is not None and await _invoke(self._enabled, name, context) is not True:
            return False
        if name in self._preview_reads:
            check = self._preview_reads[name]
            return check is True or await _invoke(check, context) is True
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
