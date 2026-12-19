"""Crash after a committed write, then recover using the same SQLite operation ID."""

import asyncio
import json
import sqlite3
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory

from agent_inside import Agent, ToolKind, tool


class Reservation:
    """Single-shop example. The caller supplies one stable ID per reservation request."""

    def __init__(self, db, key):
        self.db, self.key = db, key

    def load(self):
        row = self.db.execute("SELECT claim FROM requests WHERE id=?", (self.key,)).fetchone()
        return json.loads(row[0]) if row else None

    def claim(self, question, call):
        data = json.dumps({"question": question, "call": call})
        with self.db:
            return (
                self.db.execute(
                    "INSERT INTO requests VALUES (?, ?) ON CONFLICT(id) DO NOTHING", (self.key, data)
                ).rowcount
                == 1
            )

    @tool(kind=ToolKind.ACTION)
    def reserve(self, sku: str):
        with self.db:
            self.db.execute("INSERT INTO reservations VALUES (?, ?)", (self.key, sku))
        raise OSError("response lost after commit")

    def reconcile(self, call):
        row = self.db.execute("SELECT sku FROM reservations WHERE id=?", (self.key,)).fetchone()
        if not row or row[0] != call["args"]["sku"]:
            return {"status": "unknown"}
        return {"status": "completed", "text": f"Reserved {row[0]}."}


class Provider:
    def generate(self, question, **context):
        return {"calls": [{"name": "reserve", "args": {"sku": "red"}}]}

    def review(self, question, proposal, **context):
        return "accept"


async def main(path):
    with closing(sqlite3.connect(path)) as db:
        db.execute("CREATE TABLE requests(id TEXT PRIMARY KEY, claim TEXT NOT NULL)")
        db.execute("CREATE TABLE reservations(id TEXT PRIMARY KEY, sku TEXT NOT NULL)")
        request = Reservation(db, "order-1")
        agent = Agent(Provider(), tools=[request.reserve], approve=lambda *_: True)
        try:
            await agent.run("Reserve red", journal=request)
        except OSError:
            pass
        else:
            raise AssertionError("expected a lost response")

    with closing(sqlite3.connect(path)) as db:
        request = Reservation(db, "order-1")
        # No model or approval callback is available after restart.
        agent = Agent(None, tools=[request.reserve])
        assert (await agent.run("Reserve white", journal=request)).finish_reason == "thread_conflict"
        result = await agent.run("Reserve red", journal=request, max_tokens=0)
        assert result.text == "Reserved red." and result.usage.total_tokens == 0
        assert db.execute("SELECT count(*) FROM reservations").fetchone()[0] == 1
        print(result.text)


if __name__ == "__main__":
    with TemporaryDirectory() as directory:
        asyncio.run(main(Path(directory) / "shop.sqlite"))
