"""Local Python host for the shared Rust turn core."""

import asyncio
import json
import uuid
from copy import deepcopy
from dataclasses import dataclass, field

from ._thread import Thread
from ._thread import approval_id as _approval_id
from ._thread import budget_scope as _budget_scope
from ._tools import Operations as _Operations
from ._tools import _cancel_record, _invoke, _matches, _portable, _schema, _wire
from ._tools import action as action
from ._tools import authorized_tools as authorized_tools
from ._tools import read as read
from ._turn import Turn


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


def _answer(schema, text):
    try:
        value = json.loads(text)
        if _matches(schema, value):
            return value
    except ValueError:
        pass
    raise ValueError("Invalid structured answer")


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
        self._storage = storage
        self._model = model
        self._reviewer = model if reviewer is None else reviewer
        self._operations = _Operations(
            tools,
            actions=actions,
            proposals=proposals,
            approve=approve,
            contract_version=contract_version,
            enabled=enabled,
        )

    async def cancel_pending(self, record, *, journal, operation, context=None):
        """The host must atomically replace this exact pending record or return False."""
        if (
            not self._operations.versioned
            or not operation
            or record.get("operation") != operation
            or record.get("state") != "pending"
        ):
            return False
        name = record["call"]["name"]
        entry = self._operations.catalog.get(name)
        if not entry or entry.get("kind") != "action" or entry["contractVersion"] != record.get("contractVersion"):
            return False
        await self._operations.require(name, context)
        return await _cancel_record(journal, record)

    def start_thread(self, *, scope=None):
        return Thread(self, scope=scope)

    def resume_thread(self, snapshot, *, scope=None):
        return Thread(self, snapshot, scope=scope)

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
            for entry in self._operations.catalog.values()
            if ("contractVersion" not in entry or (journal is not None and operation is not None))
            and await self._operations.allowed(entry["name"], context)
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
        budget_scope = _budget_scope(budget) if self._operations.versioned else None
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
                offered = {name: self._operations.specs[name] for name in data["tools"]}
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
                # Detach aliased arguments before Rust compares calls.
                for call in response.get("calls", []):
                    if call["name"] in self._operations.specs:
                        call["args"] = self._operations.arguments(call["name"], call["args"])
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
            elif "execute" in request and self._operations.specs[request["execute"][0]["name"]]["kind"] == "read":

                async def execute(call):
                    return deepcopy(await self._operations.read(call["name"], call["args"], context))

                response = await asyncio.gather(*(execute(call) for call in request["execute"]), return_exceptions=True)
                for result in response:
                    if isinstance(result, BaseException):
                        raise result
                if request.get("steerable"):
                    usage["resultBytes"] = [len(_wire(value).encode()) for value in response]
            elif any(key in request for key in ("preview", "approve", "claim", "reconcile", "execute")):
                response = await self._operations.action_step(request, journal, operation, question, context)
            elif "proposal" in request:
                await self._operations.require(request["proposal"]["name"], context)
                return finish("proposal")
            elif "complete" in request:
                return finish("completed")
            else:
                if "pending" in request and await _invoke(journal.pending, deepcopy(request["pending"])) is not True:
                    return finish("thread_conflict")
                return finish(request["stop"])
