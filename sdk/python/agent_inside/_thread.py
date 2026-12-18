"""Host-owned conversation snapshots. Store only completed question/answer pairs."""
import asyncio
from contextlib import aclosing
import uuid


class Thread:
    def __init__(self, agent, snapshot=None, *, scope=None):
        if scope is not None and (not isinstance(scope, str) or not scope.strip()):
            raise ValueError("Invalid thread scope")
        self._scope = scope
        self._agent = agent
        self._lock = asyncio.Lock()
        self._prior = []
        self.id = str(uuid.uuid4())
        if snapshot is not None:
            if snapshot["scope"] != scope:
                raise PermissionError("Thread scope mismatch")
            self.id = snapshot["id"]
            if not isinstance(self.id, str) or not self.id.strip():
                raise ValueError("Invalid thread ID")
            for pair in snapshot["prior"]:
                if not isinstance(pair, (list, tuple)) or len(pair) != 2 or not all(isinstance(s, str) for s in pair):
                    raise ValueError("Invalid thread history")
                self._prior.append(tuple(pair))

    def snapshot(self):
        return {"id": self.id, "scope": self._scope, "prior": list(self._prior)}

    def _append(self, question, result):
        if result.finish_reason == "completed":
            self._prior.append((question, result.text))

    async def run(self, question, **options):
        async with self._lock:
            result = await self._agent.run(question, prior=self._prior, **options)
            self._append(question, result)
            return result

    async def stream(self, question, **options):
        async with self._lock:
            async with aclosing(self._agent.stream(question, prior=self._prior, **options)) as stream:
                async for event in stream:
                    if "result" in event:
                        self._append(question, event["result"])
                        break
                    yield event
                else:
                    return
        yield event
