"""Local Python host for the private Rust turn experiment."""
import asyncio
from copy import deepcopy
from dataclasses import dataclass
import inspect
import json
from typing import get_type_hints

from ._turn import Turn

_TYPES = {str: "string", int: "integer", bool: "boolean"}


@dataclass(frozen=True)
class Result:
    text: str | None
    finish_reason: str


def _describe(fn, kind):
    hints = get_type_hints(fn)
    fields = {}
    for name, param in inspect.signature(fn).parameters.items():
        if (param.kind not in (param.POSITIONAL_OR_KEYWORD, param.KEYWORD_ONLY)
                or param.default is not param.empty or hints.get(name) not in _TYPES):
            raise TypeError(f"{fn.__name__}.{name} must be a required str, int or bool keyword")
        fields[name] = {"type": _TYPES[hints[name]]}
    return {
        "kind": kind,
        "description": inspect.getdoc(fn) or "",
        "parameters": {"type": "object", "properties": fields,
                       "required": list(fields), "additionalProperties": False},
    }


async def _invoke(fn, /, *args, **kwargs):
    result = fn(*args, **kwargs)
    return await result if inspect.isawaitable(result) else result


class Agent:
    """Register typed reads in tools and writes in actions. Each run owns its turn."""

    def __init__(self, provider, *, tools=(), actions=(), approve=None):
        self._provider = provider
        self._approve = approve
        self._handlers = {}
        self._tools = {}
        for kind, functions in (("read", tools), ("action", actions)):
            for fn in functions:
                name = fn.__name__
                if name in self._handlers:
                    raise ValueError(f"Duplicate tool: {name}")
                self._tools[name] = _describe(fn, kind)
                self._handlers[name] = fn

    def _validate(self, call):
        if type(call) is not dict or set(call) != {"name", "args"}:
            raise ValueError("Invalid tool call")
        name, args = call["name"], call["args"]
        if type(name) is not str or name not in self._tools or type(args) is not dict:
            raise ValueError("Unknown tool or missing arguments")
        fields = self._tools[name]["parameters"]["properties"]
        if args.keys() != fields.keys():
            raise ValueError(f"Unexpected arguments for {name}")
        for key, value in args.items():
            if (_TYPES.get(type(value)) != fields[key]["type"]
                    or (type(value) is int and abs(value) >= 2**53)):
                raise ValueError(f"Invalid argument: {name}.{key}")

    async def run(self, question: str, *, max_steps=5, routing=None) -> Result:
        reads = [n for n, t in self._tools.items() if t["kind"] == "read"]
        actions = [n for n, t in self._tools.items() if t["kind"] == "action"]
        turn = Turn(max_steps, reads, actions)
        history = []
        response = routing
        while True:
            request = json.loads(turn.step(json.dumps(response, allow_nan=False)))
            if "generate" in request:
                data = request["generate"]
                if data["evidence"] is not None:
                    history.append({"results": data["evidence"]})
                offered = {name: self._tools[name] for name in data["tools"]}
                response = await _invoke(
                    self._provider.generate, question, tools=deepcopy(offered), system=data["system"],
                    history=deepcopy(history), tier=data["tier"],
                )
                if type(response) is not dict or type(response.get("calls", [])) is not list:
                    raise ValueError("Expected a proposal")
                for call in response.get("calls", []):
                    self._validate(call)
                history.append({"proposal": deepcopy(response), "verdicts": []})
            elif "review" in request:
                proposal = request["review"]
                response = await _invoke(
                    self._provider.review, question, deepcopy(proposal), rubric=json.loads(request["rubric"]),
                    tools=deepcopy(self._tools), history=deepcopy(history),
                )
                history[-1]["verdicts"].append(response)
            elif "execute" in request:
                batch = request["execute"]
                first = batch[0]
                if first["name"] in actions:
                    if self._approve is None or await _invoke(
                        self._approve, first["name"], deepcopy(first["args"])
                    ) is not True:
                        return Result(None, "confirmation_required")
                response = await asyncio.gather(*(
                    _invoke(self._handlers[c["name"]], **c["args"]) for c in batch
                ), return_exceptions=True)
                for result in response:
                    if isinstance(result, BaseException):
                        raise result
            elif "complete" in request:
                return Result(request["complete"], "completed")
            else:
                return Result(None, request["stop"])
