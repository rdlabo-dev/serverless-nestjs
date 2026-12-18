"""Local Python host for the shared Rust turn core."""

import asyncio
import hashlib
import inspect
import json
import math
import uuid
from copy import deepcopy
from dataclasses import dataclass, field
from types import UnionType
from typing import Literal, NotRequired, Required, Union, get_args, get_origin, get_type_hints, is_typeddict

from ._thread import Thread
from ._thread import approval_id as _approval_id
from ._thread import budget_scope as _budget_scope
from ._turn import Turn
from ._turn import accepts_arguments as _accepts
from ._turn import visible_tools as _visible_tools

_TYPES = {str: "string", int: "integer", bool: "boolean"}


@dataclass(frozen=True)
class Usage:
    input_tokens: int | None
    output_tokens: int | None
    total_tokens: int | None
    cost: float | None
    calls: tuple = field(default=(), compare=False)


@dataclass(frozen=True)
class Result:
    text: str | None
    finish_reason: str
    usage: Usage
    run_id: str = field(default_factory=lambda: str(uuid.uuid4()), compare=False)
    error_code: str | None = None
    retry_after_ms: int | None = None
    output: object = None
    proposal: dict | None = None
    approval_id: str | None = None
    trace: tuple = field(default=(), compare=False, repr=False)

    @property
    def status(self) -> str:
        if self.finish_reason in ("confirmation_required", "proposal"):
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
        metadata["failure"] = {
            "reason": result.reason,
            "retryAfterMs": result.retry_after_ms,
            "replaySafe": result.replay_safe,
            "status": result.status,
            "code": result.code,
        }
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


def _describe(fn, kind, versioned=False):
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
    if kind == "read" and hasattr(fn, "__agent_read__"):
        project, paginate = fn.__agent_read__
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
    source = _wire(value)
    raw = source.encode()
    if not cursor and len(raw) <= 8192:
        return value
    version = hashlib.sha256(raw).hexdigest()
    units = source.encode("utf-16-le")
    start = 0
    if cursor and len(cursor) <= 96:
        digest, _, offset = cursor.partition(":")
        if digest == version and offset.isascii() and offset.isdecimal() and str(int(offset)) == offset:
            pos = 2 * int(offset)
            # TypeScript indexes UTF-16 code units. Never resume inside a surrogate pair.
            if 0 < pos < len(units) and not 0xDC <= units[pos + 1] <= 0xDF:
                start = pos
    length = len(units) // 2
    remaining = 8192 - 128 - len(_wire({"text": "", "nextOffset": length if length >= 1000 else None}))
    chunk = []
    for char in units[start:].decode("utf-16-le"):
        remaining -= len(_wire(char).encode()) - 2
        if remaining < 0:
            break
        chunk.append(char)
    text = "".join(chunk)
    end = (start + len(text.encode("utf-16-le"))) // 2
    return {
        "text": text,
        "nextCursor": f"{version}:{end}" if end < length else None,
        "restarted": bool(cursor) and not start,
    }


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


def _answer(schema, text):
    try:
        value = json.loads(text)
        if _matches(schema, value):
            return value
    except ValueError:
        pass
    raise ValueError("Invalid structured answer")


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
            rows.append(
                {
                    "proposal": {"calls": [proposal["proposal"]["calls"][i] for i in indices]},
                    "verdicts": [proposal["verdicts"][i] for i in indices],
                }
            )
            values = []
            for i in indices:
                replacement = plan[str(offset + i)]
                values.append(group[i] if replacement is None else replacement)
            rows.append({"results": values})
        offset += len(group)
    return deepcopy(rows)


class Agent:
    """Register typed reads in tools and writes in actions. Each run owns its turn."""

    from ._http import handle

    def __init__(
        self,
        model,
        *,
        reviewer=None,
        tools=(),
        actions=(),
        proposals=(),
        approve=None,
        contract_version=None,
        enabled=None,
        storage=None,
    ):
        if contract_version is not None and (not isinstance(contract_version, str) or not contract_version.strip()):
            raise ValueError("Expected a nonempty contract version")
        self._versioned = contract_version is not None
        self._storage = storage
        self._model = model
        self._reviewer = model if reviewer is None else reviewer
        self._approve = approve
        self._enabled = enabled
        self._previews = {}
        self._preview_reads = {}
        self._handlers = {}
        self._tools = {}
        catalog = []
        for kind, functions in (("read", tools), ("action", actions), ("proposal", proposals)):
            for fn in functions:
                name = fn.__name__
                if name in self._handlers:
                    raise ValueError(f"Duplicate tool: {name}")
                versioned = kind == "action" and self._versioned
                if hasattr(fn, "__agent_projection__") and kind != "action":
                    raise TypeError("Register actions in actions")
                if hasattr(fn, "__agent_read__") and kind != "read":
                    raise TypeError("Read policies require a read")
                tool = _describe(fn, kind, versioned)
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
                        self._handlers[key] = handler
                        self._tools[key] = {
                            "kind": "read",
                            "parameters": tool["parameters"],
                            "description": f"Preview without applying changes. {tool['description']}",
                        }
                        catalog.append({"name": key, "kind": "read", "parameters": tool["parameters"]})
                self._tools[name] = tool
                self._handlers[name] = fn
                entry = {"name": name, "kind": kind, "parameters": tool["parameters"]}
                if versioned:
                    entry.update(contractVersion=contract_version, capabilities={"approval": True, "preview": True})
                catalog.append(entry)
        self._has_actions = any(item["kind"] == "action" for item in catalog)
        self._catalog = {item["name"]: item for item in catalog}

    async def cancel_pending(self, record, *, journal, operation, context=None):
        """The host must atomically replace this exact pending record or return False."""
        if (
            not self._versioned
            or not operation
            or record.get("operation") != operation
            or record.get("state") != "pending"
        ):
            return False
        name = record["call"]["name"]
        entry = self._catalog.get(name)
        if not entry or entry.get("kind") != "action" or entry["contractVersion"] != record.get("contractVersion"):
            return False
        await self._require(name, context)
        return await _invoke(journal.cancel, deepcopy(record), deepcopy({**record, "state": "cancelled"})) is True

    def start_thread(self, *, scope=None):
        return Thread(self, scope=scope)

    def resume_thread(self, snapshot, *, scope=None):
        return Thread(self, snapshot, scope=scope)

    async def _allowed(self, name, context):
        if self._enabled is not None and await _invoke(self._enabled, name, context) is not True:
            return False
        if name in self._preview_reads:
            check = self._preview_reads[name]
            return check is True or await _invoke(check, context) is True
        return True

    async def _require(self, name, context):
        if not await self._allowed(name, context):
            raise PermissionError("Tool unavailable")

    async def _read(self, name, args, context):
        await self._require(name, context)
        fn = self._handlers[name]
        project, paginate = getattr(fn, "__agent_read__", (None, False))
        if paginate:
            args = args.copy()
            cursor = args.pop("cursor", None)
            if cursor is not None and len(cursor) > 96:
                raise ValueError("Invalid cursor")
        value = await _invoke(fn, **args, **_context_args(fn, context))
        if project is not None:
            value = await _invoke(project, value, **_context_args(project, context))
        schema = self._tools[name].get("outputSchema")
        if schema and not _matches(schema, value):
            raise ValueError("Invalid read result")
        if name in self._preview_reads:
            return json.loads(Turn.public_preview(_wire(value)))
        return _page(value, cursor) if paginate else value

    async def _action_step(self, request, journal, operation, question, context):
        if "preview" in request:
            call = request["preview"]
            name = call["name"]
            await self._require(name, context)
            fn = self._previews.get(name)
            if fn:
                return await _invoke(fn, **call["args"], **_context_args(fn, context))
            return await _invoke(journal.preview, name, call["args"])
        if "approve" in request:
            call = request["approve"]
            await self._require(call["name"], context)
            if self._approve is None:
                return False
            private = _context_args(self._approve, context)
            if "pending" in request:
                return await _invoke(self._approve, request["pending"], **private)
            return await _invoke(self._approve, call["name"], call["args"], **private) is True
        if "claim" in request:
            claim = request["claim"]
            await self._require((claim if operation is None else claim["call"])["name"], context)
            if operation is None:
                return await _invoke(journal.claim, question, claim) is True
            claimed = await _invoke(journal.claim, claim)
            return claimed if "contractVersion" in claim else claimed is True
        if "reconcile" in request:
            name = request["reconcile"]["name"]
            await self._require(name, context)
            receipt = await _invoke(journal.reconcile, request["reconcile"])
            if isinstance(receipt, dict) and receipt.get("status") == "completed" and "text" in receipt:
                return {**receipt, "text": await self._public_receipt(name, receipt["text"], context)}
            return receipt
        (call,) = request["execute"]
        name = call["name"]
        await self._require(name, context)
        fn = self._handlers[name]
        private = _context_args(fn, context)
        if "expectedVersion" in request:
            private["expected_version"] = request["expectedVersion"]
        result = await _invoke(fn, **call["args"], **private)
        if "expectedVersion" in request and isinstance(result, dict) and result == {"status": "version_conflict"}:
            return result
        return [await self._public_receipt(name, result, context)]

    async def _public_receipt(self, name, result, context):
        project = getattr(self._handlers[name], "__agent_projection__", None)
        if project is not None:
            result = await _invoke(project, result, **_context_args(project, context))
            if not isinstance(result, str):
                raise TypeError("Expected a public receipt string")
        return result

    async def stream(self, question: str, **options):
        """Progress only until the final, settled Result. Closing cancels unfinished work."""
        queue = asyncio.Queue()
        task = asyncio.create_task(self.run(question, on_event=queue.put_nowait, **options))
        task.add_done_callback(lambda _: queue.put_nowait(None))
        try:
            while (event := await queue.get()) is not None and event["type"] != "run.completed":
                yield event
            result = await task
            yield {
                **(event or {"type": "run.completed", "sequence": 1}),
                "run_id": result.run_id,
                "status": result.status,
                "result": result,
            }
        finally:
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
            if not task.cancelled():
                task.result()  # Surface settlement failures on early close.

    async def run(
        self,
        question: str,
        *,
        context=None,
        output=None,
        max_steps=5,
        routing=None,
        max_tokens=None,
        journal=None,
        prior=(),
        max_parallel_reads=None,
        steering=None,
        operation=None,
        budget=None,
        on_event=None,
        run_id=None,
    ) -> Result:
        run_id = str(uuid.uuid4()) if run_id is None else run_id
        if not isinstance(run_id, str) or not run_id.strip():
            raise ValueError("Expected a run ID")
        limits = {"maxSteps": max_steps, "maxTokens": max_tokens, "maxParallelReads": max_parallel_reads}
        if any(value is not None and type(value) is not int for value in limits.values()):
            raise ValueError("invalid_limit")
        schema = _schema(output, result="answer") if output is not None else None
        catalog = [
            entry
            for entry in self._catalog.values()
            if ("contractVersion" not in entry or (journal is not None and operation is not None))
            and await self._allowed(entry["name"], context)
        ]
        turn = Turn.configured(_wire(limits), _wire(catalog))
        trace = []
        turn.watch()

        async def publish(events):
            trace.extend(events)
            if on_event is None:
                return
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
        budget_scope = _budget_scope(budget) if self._versioned else None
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
            return await self._drive(
                turn,
                publish,
                trace,
                question,
                routing,
                journal,
                saved,
                prior,
                grant,
                active,
                operation,
                steering,
                run_id,
                budget_scope,
                context,
                schema,
            )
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

    async def _drive(
        self,
        turn,
        publish,
        trace,
        question,
        routing,
        journal,
        saved,
        prior,
        grant,
        active,
        operation,
        steering,
        run_id,
        budget_scope,
        context,
        schema,
    ):
        history = []
        request = {}

        async def infer(fn, *args, **kwargs):
            active["pending"] = {}
            value, metadata = _unpack(await _invoke(fn, question, *args, **kwargs))
            active["pending"] = metadata
            return value, metadata

        def finish(reason):
            failure = receipt.get("failure") if reason == "unavailable" else None
            code = None if reason in ("completed", "confirmation_required", "proposal") else reason
            if failure:
                code = Turn.failure_reason(_wire(failure)) or reason
            summary = request["usage"]
            usage = Usage(
                summary["inputTokens"],
                summary["outputTokens"],
                summary["totalTokens"],
                summary["cost"],
                tuple(json.loads(turn.attempts())),
            )
            return Result(
                request.get("complete"),
                reason,
                usage,
                run_id=run_id,
                output=answer if reason == "completed" and request["complete"] == accepted_text else None,
                trace=tuple(trace),
                proposal=request.get("proposal"),
                approval_id=(
                    _approval_id(request["pending"])
                    if reason == "confirmation_required" and "pending" in request
                    else None
                ),
                error_code=code,
                retry_after_ms=failure.get("retryAfterMs") if failure else None,
            )

        answer = accepted_text = None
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
                    await _invoke(steering.ack, data["redirect"])
                    history.clear()
                view = data["view"]
                history.extend({"user": user, "assistant": reply} for user, reply in data.get("prior", ()))
                if data.get("delayMs"):
                    await asyncio.sleep(data["delayMs"] / 1000)
                if data["evidence"] is not None:
                    history.append({"results": data["evidence"]})
                offered = {name: self._tools[name] for name in data["tools"]}
                system = data["system"]
                if request.get("rejection") == "invalid_output":
                    system += "\nThe last answer failed validation. Correct the JSON response."
                if schema:
                    system += "\nReturn the final answer as JSON matching this schema: " + _wire(schema)
                response, usage = await infer(
                    self._model.generate,
                    tools=deepcopy(offered),
                    system=system,
                    history=_visible(history, view["generation"]),
                    tier=data["tier"],
                )
                if "failure" in usage:
                    continue
                if type(response) is not dict or type(response.get("calls", [])) is not list:
                    raise ValueError("Expected a proposal")
                for call in response.get("calls", []):
                    args = call.get("args") if type(call) is dict else None
                    if type(args) is not dict or type(call.get("name")) is not str or not _portable(args):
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
                if schema and isinstance(response.get("text"), str) and "calls" not in response:
                    try:
                        answer = _answer(schema, response["text"])
                    except ValueError:
                        response = None
                        usage["rejection"] = "invalid_output"
                        continue
                history.append({"proposal": response, "verdicts": []})
            elif "review" in request:
                proposal = request["review"]
                accepted_text = proposal.get("text") if schema else None
                response, usage = await infer(
                    self._reviewer.review,
                    deepcopy(request["review"]),
                    rubric=json.loads(request["rubric"]),
                    tools=deepcopy(offered),
                    history=_visible(history, view["review"]),
                )
                if "failure" not in usage:
                    history[-1]["verdicts"].append(response)
            elif "execute" in request and self._tools[request["execute"][0]["name"]]["kind"] == "read":

                async def execute(call):
                    return deepcopy(await self._read(call["name"], call["args"], context))

                response = await asyncio.gather(*(execute(call) for call in request["execute"]), return_exceptions=True)
                for result in response:
                    if isinstance(result, BaseException):
                        raise result
                if request.get("steerable"):
                    usage["resultBytes"] = [len(_wire(value).encode()) for value in response]
            elif any(key in request for key in ("preview", "approve", "claim", "reconcile", "execute")):
                response = await self._action_step(request, journal, operation, question, context)
            elif "proposal" in request:
                await self._require(request["proposal"]["name"], context)
                return finish("proposal")
            elif "complete" in request:
                return finish("completed")
            else:
                if "pending" in request and await _invoke(journal.pending, deepcopy(request["pending"])) is not True:
                    return finish("thread_conflict")
                return finish(request["stop"])
