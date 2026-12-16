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
    total_tokens: int | None
    cost: float | None = None


@dataclass(frozen=True)
class Metered:
    value: object
    tokens: int
    charge: dict | None = None


@dataclass(frozen=True)
class ProviderFailure:
    reason: str
    retry_after_ms: int | None = None
    replay_safe: bool = False


def _unpack(result):
    metadata = {}
    if isinstance(result, Metered):
        metadata.update(tokens=result.tokens, charge=result.charge)
        result = result.value
    if isinstance(result, ProviderFailure):
        metadata["failure"] = {"reason": result.reason, "retryAfterMs": result.retry_after_ms,
                               "replaySafe": result.replay_safe}
        return None, metadata
    return result, metadata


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

        self._catalog = json.dumps([
            {"name": name, "kind": tool["kind"],
             "fields": {key: field["type"] for key, field in tool["parameters"]["properties"].items()}}
            for name, tool in self._tools.items()
        ])

    async def run(self, question: str, *, max_steps=5, routing=None, max_tokens=None, journal=None, prior=(),
                  max_parallel_reads=None) -> Result:
        turn = Turn(max_steps, self._catalog)
        history = []
        reduced = {}
        response, usage = _unpack(routing)
        if max_parallel_reads is not None:
            usage["maxParallelReads"] = max_parallel_reads
        if prior:
            usage["dialogue"] = {"question": question, "prior": prior}
        if journal is not None:
            usage["journal"] = {"question": question, "saved": await _invoke(journal.load)}
        while True:
            # Deliver pending cancellation before claiming or dispatching work,
            # even when the preceding callback was synchronous.
            await asyncio.sleep(0)
            receipt = {"value": response, "maxTokens": max_tokens, **usage}
            request = json.loads(turn.step(json.dumps(receipt, allow_nan=False)))
            usage, max_tokens = {}, None
            if "generate" in request:
                data = request["generate"]
                for user, assistant in data.get("prior", ()):
                    history.append({"user": user, "assistant": assistant})
                if data.get("delayMs"):
                    await asyncio.sleep(data["delayMs"] / 1000)
                if data["evidence"] is not None:
                    history.append({"results": data["evidence"]})
                if "reduced" in data:
                    indices = (i for i, row in enumerate(history) if "results" in row)
                    reduced = dict(zip(indices, data["reduced"], strict=True))
                messages = history.copy()
                for i, results in reduced.items():
                    messages[i] = {"results": results}
                offered = {name: self._tools[name] for name in data["tools"]}
                response = await _invoke(
                    self._provider.generate, question, tools=deepcopy(offered), system=data["system"],
                    history=deepcopy(messages), tier=data["tier"],
                )
                response, usage = _unpack(response)
                if "failure" in usage:
                    if usage["failure"]["reason"] == "context_length_exceeded":
                        usage["failure"]["results"] = [row["results"] for row in history if "results" in row]
                    continue
                if type(response) is not dict or type(response.get("calls", [])) is not list:
                    raise ValueError("Expected a proposal")
                for call in response.get("calls", []):
                    # JSON erases native distinctions such as IntEnum versus int.
                    args = call.get("args") if type(call) is dict else None
                    if (type(args) is not dict or type(call.get("name")) is not str
                            or any(type(k) is not str or type(v) not in _TYPES for k, v in args.items())):
                        raise ValueError("Expected a named call with native scalar arguments")
                response = deepcopy(response)
                history.append({"proposal": response, "verdicts": []})
            elif "review" in request:
                proposal = request["review"]
                response = await _invoke(
                    self._provider.review, question, deepcopy(proposal), rubric=json.loads(request["rubric"]),
                    tools=deepcopy(self._tools), history=deepcopy(history),
                )
                response, usage = _unpack(response)
                if "failure" not in usage:
                    history[-1]["verdicts"].append(response)
            elif "approve" in request:
                call = request["approve"]
                response = self._approve is not None and await _invoke(
                    self._approve, call["name"], call["args"]
                ) is True
            elif "claim" in request:
                response = await _invoke(journal.claim, question, request["claim"]) is True
            elif "reconcile" in request:
                response = await _invoke(journal.reconcile, request["reconcile"])
            elif "execute" in request:
                async def execute(call):
                    name = call["name"]
                    result = await _invoke(self._handlers[name], **call["args"])
                    return deepcopy(result) if self._tools[name]["kind"] == "read" else result

                response = await asyncio.gather(*(
                    execute(call) for call in request["execute"]
                ), return_exceptions=True)
                for result in response:
                    if isinstance(result, BaseException):
                        raise result
            elif "complete" in request:
                return Result(request["complete"], "completed", request["totalTokens"], request["cost"])
            else:
                return Result(None, request["stop"], request["totalTokens"], request["cost"])
