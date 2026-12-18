"""Local Python host for the shared Rust turn core."""
import asyncio
from copy import deepcopy
from dataclasses import dataclass, field
import inspect
import json
import math
import uuid
from types import UnionType
from typing import Literal, NotRequired, Required, Union, get_args, get_origin, get_type_hints, is_typeddict

from ._turn import Turn, accepts_arguments as _accepts, visible_tools as _visible_tools

_TYPES = {str: "string", int: "integer", bool: "boolean"}


@dataclass(frozen=True)
class Usage:
    input_tokens: int | None
    output_tokens: int | None
    total_tokens: int | None
    cost: float | None


@dataclass(frozen=True)
class Result:
    text: str | None
    finish_reason: str
    usage: Usage
    run_id: str = field(default_factory=lambda: str(uuid.uuid4()), compare=False)
    error_code: str | None = None
    retry_after_ms: int | None = None

    @property
    def status(self) -> str:
        if self.finish_reason == "confirmation_required":
            return "interrupted"
        if self.finish_reason in ("completed", "max_steps", "budget_exceeded", "cancelled"):
            return self.finish_reason
        return "error"


@dataclass(frozen=True)
class Metered:
    value: object
    tokens: int | None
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
        # An unmetered classification still ran, even if it chose no route.
        metadata.update(tokens=result.tokens, charge=result.charge if result.charge is not None else {})
        result = result.value
    if isinstance(result, ProviderFailure):
        metadata["failure"] = {"reason": result.reason, "retryAfterMs": result.retry_after_ms,
                               "replaySafe": result.replay_safe, "status": result.status, "code": result.code}
        return None, metadata
    return result, metadata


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
        for name, field in get_type_hints(hint, include_extras=True).items():
            marker = get_origin(field)
            if marker is Required or (marker is not NotRequired and name in hint.__required_keys__):
                required.append(name)
            if marker in (Required, NotRequired):
                field, = get_args(field)
            fields[name] = _schema(field, (*parents, hint), result and f"{result}.{name}")
        return _object(fields, required)
    if result:
        raise TypeError(f"Unsupported read result {result}: {hint!r}. Use a TypedDict for public fields "
                        "or dict[str, T] for a collection of public values with a supported type.")
    raise TypeError(f"Unsupported tool parameter: {hint!r}")


def _describe(fn, kind, versioned=False):
    hints = get_type_hints(fn)
    fields, required = {}, []
    parameters = dict(inspect.signature(fn).parameters)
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
    if kind == "read" and "return" in hints:
        spec["outputSchema"] = _schema(hints["return"], result=fn.__name__)
    return spec


async def _read(fn, spec, args):
    result = await _invoke(fn, **args)
    schema = spec.get("outputSchema")
    if schema and (not _portable(result, output=True) or not _accepts(_wire(schema), _wire(result), output=True)):
        raise ValueError("Invalid read result")
    return result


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


async def _invoke(fn, /, *args, **kwargs):
    result = fn(*args, **kwargs)
    return await result if inspect.isawaitable(result) else result


def authorized_tools(requirements, *, current, scopes):
    """Select functions requiring grants in both current membership and credential scopes."""
    catalog = [{"name": fn.__name__, "permissions": permissions} for fn, permissions in requirements.items()]
    visible = set(json.loads(_visible_tools(_wire(dict(catalog=catalog, current=current, scopes=scopes)))))
    return [fn for fn in requirements if fn.__name__ in visible]


def _visible(history, plan):
    """Apply Rust's indices to adjacent proposal/results pairs in the native transcript."""
    rows = []
    offset = 0
    for row in history:
        if "results" not in row:
            rows.append(row)
            continue
        proposal = rows.pop()
        group = row["results"]
        indices = [i for i in range(len(group)) if str(offset + i) in plan]
        if indices:
            rows.append({"proposal": {"calls": [proposal["proposal"]["calls"][i] for i in indices]},
                         "verdicts": [proposal["verdicts"][i] for i in indices]})
            values = []
            for i in indices:
                replacement = plan[str(offset + i)]
                values.append(group[i] if replacement is None else replacement)
            rows.append({"results": values})
        offset += len(group)
    return deepcopy(rows)


class Agent:
    """Register typed reads in tools and writes in actions. Each run owns its turn."""

    def __init__(self, model, *, reviewer=None, tools=(), actions=(), approve=None, contract_version=None):
        if contract_version is not None and (not isinstance(contract_version, str) or not contract_version.strip()):
            raise ValueError("Expected a nonempty contract version")
        self._versioned = contract_version is not None
        self._model = model
        self._reviewer = model if reviewer is None else reviewer
        self._approve = approve
        self._handlers = {}
        self._tools = {}
        catalog = []
        for kind, functions in (("read", tools), ("action", actions)):
            for fn in functions:
                name = fn.__name__
                if name in self._handlers:
                    raise ValueError(f"Duplicate tool: {name}")
                versioned = kind == "action" and self._versioned
                tool = _describe(fn, kind, versioned)
                self._tools[name] = tool
                self._handlers[name] = fn
                entry = {"name": name, "kind": kind, "parameters": tool["parameters"]}
                if versioned:
                    entry.update(contractVersion=contract_version, capabilities={"approval": True, "preview": True})
                catalog.append(entry)
        self._catalog = json.dumps(catalog)

    async def stream(self, question: str, **options):
        """Progress only until the final, settled Result. Closing cancels unfinished work."""
        queue = asyncio.Queue()
        task = asyncio.create_task(self.run(question, on_event=queue.put_nowait, **options))
        task.add_done_callback(lambda _: queue.put_nowait(None))
        try:
            while (event := await queue.get()) is not None and event["type"] != "run.completed":
                yield event
            result = await task
            yield {**(event or {"type": "run.completed", "sequence": 1}),
                   "run_id": result.run_id, "status": result.status, "result": result}
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            if not task.cancelled():
                task.result()  # Surface settlement failures on early close.

    async def run(self, question: str, *, max_steps=5, routing=None, max_tokens=None, journal=None, prior=(),
                  max_parallel_reads=None, steering=None, operation=None, budget=None, on_event=None, run_id=None) -> Result:
        run_id = str(uuid.uuid4()) if run_id is None else run_id
        if not isinstance(run_id, str) or not run_id.strip():
            raise ValueError("Expected a run ID")
        limits = {"maxSteps": max_steps, "maxTokens": max_tokens, "maxParallelReads": max_parallel_reads}
        if any(value is not None and type(value) is not int for value in limits.values()):
            raise ValueError("invalid_limit")
        turn = Turn.configured(_wire(limits), self._catalog)
        if on_event is not None:
            turn.watch()

        async def publish(events):
            # Rust already committed the event sequence. Drain the batch before
            # propagating cancellation, including a queued terminal event.
            cancelled = None
            for event in events:
                try:
                    await _invoke(on_event, {**event, "run_id": run_id})
                except asyncio.CancelledError as error:
                    cancelled = error
                except Exception:
                    pass  # Diagnostic observers cannot change dispatch.
            if cancelled is not None:
                raise cancelled
            if events:
                # A synchronous observer can also cancel the current task.
                await asyncio.sleep(0)

        if callable(routing) and not turn.can_classify():
            routing = None
        budget_scope = None
        if self._versioned and budget is not None:
            budget_scope = getattr(budget, "scope", None)
            if not isinstance(budget_scope, str) or not budget_scope.strip():
                raise ValueError("Versioned actions require a nonempty budget.scope")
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
                return Result(None, "budget_exceeded", Usage(0, 0, 0, 0), run_id=run_id, error_code="budget_exceeded")
            grant = {"tokens": reservation["tokens"], "cost": reservation["cost"]}
        try:
            return await self._drive(turn, publish, question, routing, journal, saved, prior,
                                     grant, active, operation, steering, run_id, budget_scope)
        except BaseException as error:
            await publish(json.loads(turn.finish(isinstance(error, asyncio.CancelledError))))
            raise
        finally:
            if grant:
                settlement = asyncio.create_task(update(pending=active.get("pending")))
                # Closing the stream and cancelling close itself must both wait for the hold.
                cancelled = None
                while not settlement.done():
                    try:
                        await asyncio.shield(settlement)
                    except asyncio.CancelledError as error:
                        cancelled = cancelled or error
                settlement.result()
                if cancelled is not None:
                    raise cancelled

    async def _drive(self, turn, publish, question, routing, journal, saved, prior,
                     grant, active, operation, steering, run_id, budget_scope):
        history = []
        request = {}

        async def infer(fn, *args, **kwargs):
            active["pending"] = {}
            value, metadata = _unpack(await _invoke(fn, question, *args, **kwargs))
            active["pending"] = metadata
            return value, metadata

        def finish(reason):
            failure = receipt.get("failure") if reason == "unavailable" else None
            code = None if reason in ("completed", "confirmation_required") else reason
            if failure:
                code = Turn.failure_reason(_wire(failure)) or reason
            summary = request["usage"]
            usage = Usage(summary["inputTokens"], summary["outputTokens"], summary["totalTokens"], summary["cost"])
            return Result(request.get("complete"), reason, usage, run_id=run_id,
                          error_code=code, retry_after_ms=failure.get("retryAfterMs") if failure else None)

        offered = {}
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
        if prior:
            usage["dialogue"] = {"question": question, "prior": prior}
        if operation is not None:
            usage["operation"] = operation
        if journal is not None:
            usage["journal"] = {"question": question, "saved": saved}
            if budget_scope is not None:
                usage["journal"]["budgetScope"] = budget_scope
        while True:
            # Deliver pending cancellation before claiming or dispatching work,
            # even when the preceding callback was synchronous.
            await asyncio.sleep(0)
            receipt = {"value": response, **usage}
            if request.get("steerable") and steering is not None and "failure" not in usage:
                receipt["steer"] = steering.peek()
            encoded = _wire(receipt)
            active.clear()
            request = json.loads(turn.step(encoded))
            await publish(request.get("events", ()))
            usage = {}
            if "generate" in request:
                if self._model is None:
                    raise TypeError("A model is required for generation")
                data = request["generate"]
                if "redirect" in data:
                    question += "\n" + data["redirect"]
                    steering.ack(data["redirect"])
                    history.clear()
                view = data["view"]
                history.extend({"user": user, "assistant": reply} for user, reply in data.get("prior", ()))
                if data.get("delayMs"):
                    await asyncio.sleep(data["delayMs"] / 1000)
                if data["evidence"] is not None:
                    history.append({"results": data["evidence"]})
                offered = {name: self._tools[name] for name in data["tools"]}
                response, usage = await infer(
                    self._model.generate, tools=deepcopy(offered), system=data["system"],
                    history=_visible(history, view["generation"]), tier=data["tier"],
                )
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
                response, usage = await infer(
                    self._reviewer.review, deepcopy(request["review"]), rubric=json.loads(request["rubric"]),
                    tools=deepcopy(offered), history=_visible(history, view["review"]),
                )
                if "failure" not in usage:
                    history[-1]["verdicts"].append(response)
            elif "preview" in request:
                call = request["preview"]
                response = await _invoke(journal.preview, call["name"], call["args"])
            elif "approve" in request and "pending" in request:
                response = self._approve is not None and await _invoke(self._approve, request["pending"])
            elif "approve" in request:
                call = request["approve"]
                response = self._approve is not None and await _invoke(
                    self._approve, call["name"], call["args"]
                ) is True
            elif "claim" in request:
                if operation is None:
                    response = await _invoke(journal.claim, question, request["claim"]) is True
                else:
                    versioned = "contractVersion" in request["claim"]
                    claimed = await _invoke(journal.claim, request["claim"])
                    response = claimed if versioned else claimed is True
            elif "reconcile" in request:
                response = await _invoke(journal.reconcile, request["reconcile"])
            elif "execute" in request:
                async def execute(call):
                    name = call["name"]
                    if "expectedVersion" in request:
                        return await _invoke(self._handlers[name], expected_version=request["expectedVersion"], **call["args"])
                    if self._tools[name]["kind"] == "read":
                        return deepcopy(await _read(self._handlers[name], self._tools[name], call["args"]))
                    return await _invoke(self._handlers[name], **call["args"])

                response = await asyncio.gather(*(
                    execute(call) for call in request["execute"]
                ), return_exceptions=True)
                for result in response:
                    if isinstance(result, BaseException):
                        raise result
                if "expectedVersion" in request and isinstance(response[0], dict):
                    response = response[0]
                if request.get("steerable"):
                    usage["resultBytes"] = [len(_wire(value).encode()) for value in response]
            elif "complete" in request:
                return finish("completed")
            else:
                if "pending" in request and await _invoke(journal.pending, request["pending"]) is not True:
                    return finish("thread_conflict")
                return finish(request["stop"])
