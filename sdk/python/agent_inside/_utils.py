"""Shared JSON encoding and sync or async callback invocation."""

import inspect
import json


def _wire(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def _optional_keyword(fn, name, value):
    """Only pass host metadata when the callback explicitly requests it."""
    try:
        param = inspect.signature(fn).parameters.get(name)
    except (TypeError, ValueError):
        return {}
    return {name: value} if param and param.kind == param.KEYWORD_ONLY else {}


async def _invoke(fn, /, *args, **kwargs):
    result = fn(*args, **kwargs)
    return await result if inspect.isawaitable(result) else result
