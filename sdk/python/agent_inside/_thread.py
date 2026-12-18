"""Host-owned conversation snapshots. Store only completed question/answer pairs."""
import asyncio
from contextlib import aclosing, asynccontextmanager
import hashlib
import json
import uuid


def approval_id(record):
    # Persist a comparison key, never approval evidence, in conversation storage.
    data = json.dumps(record, sort_keys=True, allow_nan=False, separators=(",", ":"))
    return hashlib.sha256(data.encode()).hexdigest()


class _ThreadSteering:
    def __init__(self, source, turns):
        self.peek = source.peek
        self._source = source
        self._turns = turns

    def ack(self, text):
        self._source.ack(text)
        self._turns.append(text)


class Thread:
    def __init__(self, agent, snapshot=None, *, scope=None):
        if (scope is not None or agent._storage is not None) and (not isinstance(scope, str) or not scope.strip()):
            raise ValueError("Invalid thread scope")
        self._scope = scope
        self._agent = agent
        self._lock = asyncio.Lock()
        self._prior = []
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
        self._prior = prior
        self._checkpoint = snapshot.get("checkpoint")

    def snapshot(self):
        data = {"id": self.id, "scope": self._scope, "prior": list(self._prior)}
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
                if not self._new or saved is not None:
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
                options["run_id"] = recover
                question = checkpoint["question"]
            elif self._checkpoint:
                raise ValueError("Recover or discard the pending turn")
            if row is not None:
                if not isinstance(question, str) or not question.strip():
                    raise ValueError("Expected a question")
                if options.get("output") is not None:
                    raise ValueError("Structured output cannot be checkpointed")
                if self._agent._has_actions and (not self._agent._versioned or
                        not options.get("operation") or options.get("journal") is None):
                    raise ValueError("Durable actions require versioning, operation and journal")
                run_id = options.setdefault("run_id", str(uuid.uuid4()))
                if not isinstance(run_id, str) or not run_id.strip():
                    raise ValueError("Invalid run ID")
                if recover is None:
                    self._checkpoint = dict(run_id=run_id, question=question, operation=options.get("operation"))
                    await self._save(row)
                elif self._checkpoint.get("pending"):
                    from . import _invoke
                    saved = await _invoke(options["journal"].load)
                    if not saved or approval_id({**saved, "state": "pending"}) != self._checkpoint["pending"]:
                        raise ValueError("Pending operation changed")
            messages = [question]
            if options.get("steering") is not None:
                options["steering"] = _ThreadSteering(options["steering"], messages)
            try:
                yield row, messages
            except BaseException:
                if row is not None and self._checkpoint and len(messages) > 1:
                    self._checkpoint["question"] = "\n".join(messages)
                    await self._save(row)
                raise

    async def _finish(self, row, messages, result):
        question = "\n".join(messages)
        if result.finish_reason == "completed":
            self._prior.append((question, result.text))
        if self._checkpoint and result.finish_reason in ("confirmation_required", "thread_conflict", "outcome_unknown"):
            self._checkpoint["question"] = question
            if result.approval_id:
                self._checkpoint["pending"] = result.approval_id
        else:
            self._checkpoint = None
        await self._save(row)

    async def _run(self, question, options, recover=None):
        async with self._turn(question, options, recover) as (row, messages):
            result = await self._agent.run(messages[0], prior=self._prior, **options)
            await self._finish(row, messages, result)
            return result

    async def run(self, question, **options):
        return await self._run(question, options)

    async def recover(self, run_id, **options):
        if self._agent._storage is None or not run_id:
            raise ValueError("Recovery requires storage and a run ID")
        return await self._run(None, options, run_id)

    async def discard(self, run_id, *, context=None, journal=None, operation=None):
        async with self._session() as row:
            checkpoint = self._checkpoint
            if not checkpoint or checkpoint["run_id"] != run_id or checkpoint["operation"] != operation:
                return False
            if operation is not None:
                if journal is None:
                    return False
                from . import _invoke
                record = await _invoke(journal.load)
                if not record or approval_id(record) != checkpoint.get("pending"):
                    return False
                if not await self._agent.cancel_pending(record, journal=journal, operation=operation, context=context):
                    return False
            self._checkpoint = None
            await self._save(row)
            return True

    async def stream(self, question, **options):
        async with self._turn(question, options) as (row, messages):
            async with aclosing(self._agent.stream(question, prior=self._prior, **options)) as stream:
                async for event in stream:
                    if "result" in event:
                        await self._finish(row, messages, event["result"])
                        break
                    yield event
                else:
                    return
        yield event
