"""Resume a read after reopening SQLite. One process, no network or credentials."""

import asyncio
import json
import sqlite3
from contextlib import asynccontextmanager, closing
from pathlib import Path
from tempfile import TemporaryDirectory

from agent_inside import Agent


def sqlite_store(path):
    # One writer process. For multiple workers use a distributed per-thread lock.
    lock = asyncio.Lock()

    @asynccontextmanager
    async def store(scope, key):
        async with lock:
            with closing(sqlite3.connect(path, autocommit=True)) as db:
                db.execute("CREATE TABLE IF NOT EXISTS chats (owner TEXT, id TEXT, body TEXT, PRIMARY KEY(owner,id))")

                class Row:
                    async def load(self):
                        row = db.execute("SELECT body FROM chats WHERE owner=? AND id=?", (scope, key)).fetchone()
                        return json.loads(row[0]) if row else None

                    async def save(self, snapshot):
                        db.execute("INSERT OR REPLACE INTO chats VALUES (?,?,?)", (scope, key, json.dumps(snapshot)))

                yield Row()

    return store


class Offline:
    def generate(self, question, **options):
        raise ConnectionError("lost connection")


class Online:
    def generate(self, question, *, history, **options):
        if history:
            assert history[-1]["assistant"] == "Four seats."
            return {"text": "Yes, four."}
        assert question == "How many seats?"
        return {"text": "Four seats."}

    def review(self, *args, **options):
        return "accept"


async def main():
    with TemporaryDirectory() as directory:
        path = Path(directory) / "bookings.db"
        thread = Agent(Offline()).threads(sqlite_store(path)).start_thread(scope="shop/user")
        try:
            await thread.run("How many seats?", run_id="lookup")
        except ConnectionError:
            pass
        agent = Agent(Online()).threads(sqlite_store(path))
        restored = agent.resume_thread(thread.id, scope="shop/user")
        print((await restored.recover("lookup")).text)
        print((await restored.run("Was that four?")).text)


if __name__ == "__main__":
    asyncio.run(main())
