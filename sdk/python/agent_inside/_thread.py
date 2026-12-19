"""Host-owned conversation snapshots. Store only completed question/answer pairs."""

import asyncio
import hashlib
import json
import uuid
from contextlib import aclosing, asynccontextmanager
from copy import deepcopy

from ._utils import _invoke


async def _cancel_record(journal, record):
    return await _invoke(journal.cancel, deepcopy(record), deepcopy({**record, "state": "cancelled"})) is True


def approval_id(record):
    # Persist a comparison key, never approval evidence, in conversation storage.
    data = json.dumps(record, sort_keys=True, allow_nan=False, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


def budget_scope(budget):
    if budget is None:
        return None
    scope = getattr(budget, "scope", None)
    if not isinstance(scope, str) or not scope.strip():
        raise ValueError("A durable budget requires a nonempty budget.scope")
    return scope


def _matches_pending(checkpoint, record):
    key = approval_id({**record, "state": "pending"})
    return key in (checkpoint.get("pending"), checkpoint.get("next_pending"))


class _RecoveryJournal:
    """Check the record actually consumed by the turn. Keep host writes atomic."""

    def __init__(self, journal, checkpoint, save):
        self._journal = journal
        self._checkpoint = checkpoint
        self._save = save

    def __getattr__(self, name):
        return getattr(self._journal, name)

    async def load(self):
        saved = await _invoke(self._journal.load)
        if not self._checkpoint.get("pending") and (saved is None or not self._checkpoint.get("next_pending")):
            return saved
        if not saved or not _matches_pending(self._checkpoint, saved):
            raise ValueError("Pending operation changed")
        self._checkpoint["pending"] = approval_id({**saved, "state": "pending"})
        self._checkpoint.pop("next_pending", None)
        return saved

    async def pending(self, record):
        # Pin the candidate before the first write or a replacement.
        # Until the journal commits, its previous state may also be absent.
        key = approval_id(record)
        if key != self._checkpoint.get("pending"):
            self._checkpoint["next_pending"] = key
            await self._save()
        return await _invoke(self._journal.pending, record)


class _ThreadSteering:
    def __init__(self, source, turns, persist):
        self.peek = source.peek
        self._source = source
        self._turns = turns
        self._persist = persist

    async def ack(self, text):
        self._turns.append(text)
        await self._persist()
        await _invoke(self._source.ack, text)


class _History:
    """Bind the exact catalog selected for generation before consuming any prior answer."""

    def __init__(self, thread, row, recovering):
        self.recovering = recovering
        self.thread = thread
        self.row = row

    async def open(self, catalog):
        thread = self.thread
        names = sorted(entry["name"] for entry in catalog)
        if thread._tools != names and (thread._prior or self.recovering):
            raise PermissionError("Thread unavailable")
        thread._tools = names
        if not self.recovering:
            await thread._save(self.row)
        return thread._prior


class Thread:
    """Serialize turns in one conversation and retain completed question and answer pairs."""

    def __init__(self, agent, snapshot=None, *, scope=None):
        """Bind the conversation to an agent and optionally restore a trusted snapshot or stored ID."""
        if (scope is not None or agent._storage is not None) and (not isinstance(scope, str) or not scope.strip()):
            raise ValueError("Invalid thread scope")
        self._scope = scope
        self._agent = agent
        self._lock = asyncio.Lock()
        self._prior = []
        self._tools = None
        self._checkpoint = None
        self._new = snapshot is None
        self.id = str(uuid.uuid4()) if self._new else snapshot if isinstance(snapshot, str) else snapshot["id"]
        if not isinstance(self.id, str) or not self.id.strip():
            raise ValueError("Invalid thread ID")
        if isinstance(snapshot, str):
            if agent._storage is None:
                raise ValueError("Resuming by ID requires storage")
        elif snapshot is not None:
            if agent._storage is not None:
                raise ValueError("Resume stored conversations by ID")
            self._restore(snapshot)
            if self._checkpoint:
                raise ValueError("Checkpoints require durable storage")

    def _restore(self, snapshot):
        if not snapshot or snapshot["scope"] != self._scope or snapshot["id"] != self.id:
            raise PermissionError("Thread unavailable")
        prior = []
        for pair in snapshot["prior"]:
            if not isinstance(pair, (list, tuple)) or len(pair) != 2 or not all(isinstance(s, str) for s in pair):
                raise ValueError("Invalid thread history")
            prior.append(tuple(pair))
        self._tools = snapshot.get("tools")
        self._prior = prior
        self._checkpoint = snapshot.get("checkpoint")

    def snapshot(self):
        """Return the current local history, scope, tool names and any checkpoint for trusted storage."""
        data = {"id": self.id, "scope": self._scope, "prior": list(self._prior)}
        if self._tools is not None:
            data["tools"] = list(self._tools)
        if self._checkpoint:
            data["checkpoint"] = self._checkpoint.copy()
        return data

    @asynccontextmanager
    async def _session(self):
        async with self._lock:
            if self._agent._storage is None:
                yield None
                return
            async with self._agent._storage(self._scope, self.id) as row:
                saved = await row.load()
                if self._new and saved is None:
                    # An earlier attempt can fail before the initial checkpoint reaches storage.
                    self._checkpoint = None
                else:
                    self._restore(saved)
                yield row

    async def _save(self, row):
        if row is not None:
            await row.save(self.snapshot())
            self._new = False

    @asynccontextmanager
    async def _turn(self, question, options, recover=None):
        async with self._session() as row:
            if recover is not None:
                checkpoint = self._checkpoint
                if not checkpoint or checkpoint["run_id"] != recover:
                    raise ValueError("No matching checkpoint")
                if checkpoint["operation"] != options.get("operation"):
                    raise ValueError("Operation mismatch")
                if checkpoint.get("budget_scope") != budget_scope(options.get("budget")):
                    raise ValueError("Budget scope mismatch")
                options["run_id"] = recover
                question = checkpoint["question"]
            elif self._checkpoint:
                raise ValueError("Recover or discard the pending turn")
            if row is not None:
                if not isinstance(question, str) or not question.strip():
                    raise ValueError("Expected a question")
                if options.get("output") is not None:
                    raise ValueError("Structured output cannot be checkpointed")
                if self._agent._operations.has_actions and (
                    not self._agent._operations.versioned
                    or not options.get("operation")
                    or options.get("journal") is None
                ):
                    raise ValueError("Durable actions require versioning, operation and journal")
                run_id = options.setdefault("run_id", str(uuid.uuid4()))
                if not isinstance(run_id, str) or not run_id.strip():
                    raise ValueError("Invalid run ID")
                if recover is None:
                    self._checkpoint = dict(
                        run_id=run_id,
                        question=question,
                        operation=options.get("operation"),
                        budget_scope=budget_scope(options.get("budget")),
                    )
                if options.get("journal") is not None:
                    options["journal"] = _RecoveryJournal(options["journal"], self._checkpoint, lambda: self._save(row))
            messages = [question]
            if options.get("steering") is not None:

                async def persist():
                    if row is not None:
                        self._checkpoint["question"] = "\n".join(messages)
                        await self._save(row)

                options["steering"] = _ThreadSteering(options["steering"], messages, persist)
            yield row, messages

    async def _finish(self, row, messages, result):
        question = "\n".join(messages)
        if result.finish_reason == "completed":
            self._prior.append((question, result.text))
        if self._checkpoint and (
            result.finish_reason in ("confirmation_required", "thread_conflict", "outcome_unknown")
            or (self._checkpoint.get("pending") and result.status == "budget_exceeded")
        ):
            self._checkpoint["question"] = question
            if result.approval_id:
                self._checkpoint["pending"] = result.approval_id
                self._checkpoint.pop("next_pending", None)
        else:
            self._checkpoint = None
        await self._save(row)

    async def _run(self, question, options, recover=None):
        async with self._turn(question, options, recover) as (row, messages):
            result = await self._agent.run(messages[0], prior=_History(self, row, recover is not None), **options)
            await self._finish(row, messages, result)
            return result

    async def run(self, question, **options):
        """Run a question with the conversation history and save the exchange on completion."""
        return await self._run(question, options)

    async def recover(self, run_id, **options):
        """Resume a stored checkpoint by run ID. For a write, supply the original operation ID and journal."""
        if self._agent._storage is None or not run_id:
            raise ValueError("Recovery requires storage and a run ID")
        return await self._run(None, options, run_id)

    async def discard(self, run_id, *, context=None, journal=None, operation=None, budget=None):
        """Return True when the matching checkpoint is cleared. A claimed write requires reconciliation."""
        async with self._session() as row:
            checkpoint = self._checkpoint
            if not checkpoint or checkpoint["run_id"] != run_id or checkpoint["operation"] != operation:
                return False
            if checkpoint.get("budget_scope") != budget_scope(budget):
                return False
            if operation is not None:
                if journal is None:
                    return False
                record = await _invoke(journal.load)
                # A previous attempt may have committed the cancellation but
                # failed to save the thread. Accept only that exact cancellation.
                matches = record is not None and _matches_pending(checkpoint, record)
                if not checkpoint.get("pending") and not matches:
                    # Only the host can prove absence and reserve the ID in one transaction.
                    cancelled = dict(operation=operation, question=checkpoint["question"], state="cancelled")
                    if checkpoint.get("budget_scope"):
                        cancelled["budgetScope"] = checkpoint["budget_scope"]
                    if record is None:
                        if await _invoke(journal.cancel, None, cancelled) is not True:
                            return False
                    elif record != cancelled:
                        return False
                # The scoped checkpoint identifies the exact pending request even
                # if the owner can no longer execute the action. The journal must
                # still check ownership and compare the record atomically.
                elif (
                    not matches
                    or record.get("state") not in ("pending", "cancelled")
                    or record.get("operation") != operation
                    or (record["state"] == "pending" and not await _cancel_record(journal, record))
                ):
                    return False
            self._checkpoint = None
            await self._save(row)
            return True

    async def stream(self, question, **options):
        """Yield progress for this turn and save the conversation before yielding the final Result event."""
        async with self._turn(question, options) as (row, messages):
            async with aclosing(self._agent.stream(question, prior=_History(self, row, False), **options)) as stream:
                async for event in stream:
                    if "result" in event:
                        await self._finish(row, messages, event["result"])
                        break
                    yield event
                else:
                    return
        yield event
