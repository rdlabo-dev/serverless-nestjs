"""Local Python host for the private Rust turn experiment."""
import asyncio
from copy import deepcopy
from dataclasses import dataclass
import inspect
import json
import uuid
from types import UnionType
from typing import Literal, NotRequired, Required, Union, get_args, get_origin, get_type_hints, is_typeddict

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
    reason: str | None = None
    retry_after_ms: int | None = None
    replay_safe: bool = False
    status: int | None = None
    code: str | None = None


def _wire(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))


def _unpack(result):
    metadata = {}
    if isinstance(result, Metered):
        metadata.update(tokens=result.tokens, charge=result.charge)
        result = result.value
    if isinstance(result, ProviderFailure):
        metadata["failure"] = {"reason": result.reason, "retryAfterMs": result.retry_after_ms,
                               "replaySafe": result.replay_safe, "status": result.status, "code": result.code}
        return None, metadata
    return result, metadata


def _object(fields, required):
    return {"type": "object", "properties": fields, "required": required, "additionalProperties": False}


def _schema(hint, parents=()):
    if hint in _TYPES:
        return {"type": _TYPES[hint]}
    origin, args = get_origin(hint), get_args(hint)
    if origin is list and len(args) == 1:
        return {"type": "array", "items": _schema(args[0], parents)}
    if origin is Literal and args and type(args[0]) in _TYPES and all(type(v) is type(args[0]) for v in args):
        return {"type": _TYPES[type(args[0])], "enum": list(args)}
    if origin in (Union, UnionType) and len(args) == 2 and type(None) in args:
        inner = next(arg for arg in args if arg is not type(None))
        return {"anyOf": [_schema(inner, parents), {"type": "null"}]}
    if is_typeddict(hint) and hint not in parents:
        fields, required = {}, []
        for name, field in get_type_hints(hint, include_extras=True).items():
            marker = get_origin(field)
            if marker is Required or (marker is not NotRequired and name in hint.__required_keys__):
                required.append(name)
            if marker in (Required, NotRequired):
                field, = get_args(field)
            fields[name] = _schema(field, (*parents, hint))
        return _object(fields, required)
    raise TypeError(f"Unsupported tool parameter: {hint!r}")


def _describe(fn, kind):
    hints = get_type_hints(fn)
    fields, required = {}, []
    for name, param in inspect.signature(fn).parameters.items():
        hint = hints.get(name)
        if param.kind not in (param.POSITIONAL_OR_KEYWORD, param.KEYWORD_ONLY):
            raise TypeError(f"{fn.__name__}.{name} must be a keyword")
        if param.default is param.empty:
            required.append(name)
        elif param.default is not None or type(None) not in get_args(hint):
            raise TypeError(f"{fn.__name__}.{name} only supports a nullable None default")
        fields[name] = _schema(hint)
    return {"kind": kind, "description": inspect.getdoc(fn) or "", "parameters": _object(fields, required)}


def _portable(value):
    # JSON erases distinctions such as IntEnum versus int and tuple versus list.
    if type(value) is list:
        return all(_portable(item) for item in value)
    if type(value) is dict:
        return all(type(k) is str and _portable(v) for k, v in value.items())
    return value is None or type(value) in _TYPES


async def _invoke(fn, /, *args, **kwargs):
    result = fn(*args, **kwargs)
    return await result if inspect.isawaitable(result) else result


def _visible(history, view, *, generation=False):
    """Apply Rust's indices to adjacent proposal/results pairs in the native transcript."""
    rows = []
    hidden = set(view["hidden"])
    reduced = view["reduced"] if generation else {}
    offset = 0
    for row in history:
        if "results" not in row:
            rows.append(row)
            continue
        proposal = rows.pop()
        group = row["results"]
        indices = [i for i in range(len(group)) if offset + i not in hidden]
        if indices:
            rows.append({"proposal": {"calls": [proposal["proposal"]["calls"][i] for i in indices]},
                         "verdicts": [proposal["verdicts"][i] for i in indices]})
            values = []
            for i in indices:
                key = str(offset + i)
                values.append(reduced.get(key, view["omitted"].get(key, group[i])))
            rows.append({"results": values})
        offset += len(group)
    return deepcopy(rows)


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
             "parameters": tool["parameters"]}
            for name, tool in self._tools.items()
        ])

    async def run(self, question: str, *, max_steps=5, routing=None, max_tokens=None, journal=None, prior=(),
                  max_parallel_reads=None, steering=None, operation=None, budget=None, on_event=None) -> Result:
        if max_tokens is not None and (type(max_tokens) is not int or not 0 <= max_tokens < 2**53):
            raise ValueError("invalid token limit")
        turn = Turn(max_steps, self._catalog)
        if on_event is not None:
            turn.watch()

        async def publish(events):
            # Rust already committed the event sequence. Drain the batch before
            # propagating cancellation, including a queued terminal event.
            cancelled = None
            for event in events:
                try:
                    await _invoke(on_event, event)
                except asyncio.CancelledError as error:
                    cancelled = error
                except Exception:
                    pass  # Diagnostic observers cannot change dispatch.
            if cancelled is not None:
                raise cancelled
            if events:
                # A synchronous observer can also cancel the current task.
                await asyncio.sleep(0)

        if callable(routing) and (max_tokens == 0 or max_steps == 0):
            routing = None
        saved = await _invoke(journal.load) if journal is not None else None
        grant = None
        active = {}

        async def update(**data):
            def change(account):
                return json.loads(turn.budget(json.dumps(dict(account=account, id=key, **data), allow_nan=False)))
            return await _invoke(budget.update, change)

        if budget is not None and saved is None:
            key = str(uuid.uuid4())
            reservation = await update(policy=budget.policy)
            if not reservation["granted"]:
                return Result(None, "budget_exceeded", 0, 0)
            grant = {"tokens": reservation["tokens"], "cost": reservation["cost"]}
        try:
            return await self._drive(turn, publish, question, max_tokens, routing, journal, saved, prior,
                                     max_parallel_reads, grant, active, operation, steering)
        except BaseException as error:
            await publish(json.loads(turn.finish(isinstance(error, asyncio.CancelledError))))
            raise
        finally:
            if grant:
                await asyncio.shield(update(pending=active.get("pending")))

    async def _drive(self, turn, publish, question, max_tokens, routing, journal, saved, prior,
                     max_parallel_reads, grant, active, operation, steering):
        history = []
        request = {}
        classify = callable(routing)
        if classify:
            active["pending"] = {}
            routing = await _invoke(routing) if saved is None else None
        response, usage = _unpack(routing)
        if grant:
            if classify and not usage:
                raise ValueError("A budgeted classifier must report usage")
            active["pending"] = usage.copy() if usage else None
            usage["grant"] = grant
        if max_parallel_reads is not None:
            usage["maxParallelReads"] = max_parallel_reads
        if prior:
            usage["dialogue"] = {"question": question, "prior": prior}
        if operation is not None:
            usage["operation"] = operation
        if journal is not None:
            usage["journal"] = {"question": question, "saved": saved}
        while True:
            # Deliver pending cancellation before claiming or dispatching work,
            # even when the preceding callback was synchronous.
            await asyncio.sleep(0)
            receipt = {"value": response, "maxTokens": max_tokens, **usage}
            if request.get("steerable") and steering is not None and "failure" not in usage:
                receipt["steer"] = steering.peek()
            encoded = _wire(receipt)
            active.clear()
            request = json.loads(turn.step(encoded))
            await publish(request.get("events", ()))
            usage, max_tokens = {}, None
            if "generate" in request:
                data = request["generate"]
                if "redirect" in data:
                    question += "\n" + data["redirect"]
                    steering.ack(data["redirect"])
                    history.clear()
                view = data["view"]
                for user, assistant in data.get("prior", ()):
                    history.append({"user": user, "assistant": assistant})
                if data.get("delayMs"):
                    await asyncio.sleep(data["delayMs"] / 1000)
                if data["evidence"] is not None:
                    history.append({"results": data["evidence"]})
                offered = {name: self._tools[name] for name in data["tools"]}
                active["pending"] = {}
                response = await _invoke(
                    self._provider.generate, question, tools=deepcopy(offered), system=data["system"],
                    history=_visible(history, view, generation=True), tier=data["tier"],
                )
                response, usage = _unpack(response)
                active["pending"] = usage
                if "failure" in usage:
                    continue
                if type(response) is not dict or type(response.get("calls", [])) is not list:
                    raise ValueError("Expected a proposal")
                for call in response.get("calls", []):
                    args = call.get("args") if type(call) is dict else None
                    if (type(args) is not dict or type(call.get("name")) is not str
                            or not _portable(args)):
                        raise ValueError("Expected a named call with portable arguments")
                response = deepcopy(response)
                # Materialize Python signature defaults before Rust compares calls.
                # Omitted TypedDict keys have no default and must stay absent.
                for call in response.get("calls", []):
                    if call["name"] in self._tools:
                        # deepcopy preserves aliases within one batch.
                        call["args"] = call["args"].copy()
                        params = self._tools[call["name"]]["parameters"]
                        for key in params["properties"].keys() - set(params["required"]):
                            call["args"].setdefault(key, None)
                history.append({"proposal": response, "verdicts": []})
            elif "review" in request:
                proposal = request["review"]
                active["pending"] = {}
                response = await _invoke(
                    self._provider.review, question, deepcopy(proposal), rubric=json.loads(request["rubric"]),
                    tools=deepcopy(self._tools), history=_visible(history, view),
                )
                response, usage = _unpack(response)
                active["pending"] = usage
                if "failure" not in usage:
                    history[-1]["verdicts"].append(response)
            elif "approve" in request:
                call = request["approve"]
                response = self._approve is not None and await _invoke(
                    self._approve, call["name"], call["args"]
                ) is True
            elif "claim" in request:
                if operation is None:
                    response = await _invoke(journal.claim, question, request["claim"]) is True
                else:
                    response = await _invoke(journal.claim, request["claim"]) is True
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
                if request.get("steerable"):
                    usage["resultBytes"] = [len(_wire(value).encode()) for value in response]
            elif "complete" in request:
                return Result(request["complete"], "completed", request["totalTokens"], request["cost"])
            else:
                if "pending" in request and await _invoke(journal.pending, request["pending"]) is not True:
                    return Result(None, "thread_conflict", request["totalTokens"], request["cost"])
                return Result(None, request["stop"], request["totalTokens"], request["cost"])
