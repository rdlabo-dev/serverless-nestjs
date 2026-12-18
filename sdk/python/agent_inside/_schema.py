"""Portable schemas and value checks for tool calls and structured answers."""

import math
from types import UnionType
from typing import Literal, NotRequired, Required, Union, get_args, get_origin, get_type_hints, is_typeddict

from ._turn import accepts_arguments as _accepts
from ._utils import _wire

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
