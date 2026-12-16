"""Run an offline stock comparison against a local SQLite database."""
import asyncio
from contextlib import closing
import sqlite3

from agent_inside import Agent


class OfflineProvider:
    """Only model responses are scripted. Counts come from the tool."""

    def generate(self, question, *, history, **kwargs):
        if not history:
            return {"calls": [
                {"name": "stock", "args": {"sku": sku}} for sku in ("red", "white")
            ]}
        red, white = history[-1]["results"]
        return {"text": f"赤は{red}本、白は{white}本です。"}

    def review(self, question, proposal, **kwargs):
        return "accept"


async def compare(db, provider):
    def stock(sku: str) -> int:
        """Count bottles on hand by SKU."""
        return db.execute(
            "SELECT coalesce(sum(quantity), 0) FROM inventory WHERE sku = ?", (sku,)
        ).fetchone()[0]

    agent = Agent(provider, tools=[stock])
    return await agent.run("赤と白の在庫をそれぞれ教えて")


if __name__ == "__main__":
    with closing(sqlite3.connect(":memory:")) as db:
        db.execute("CREATE TABLE inventory(sku TEXT, quantity INTEGER)")
        db.executemany("INSERT INTO inventory VALUES (?, ?)", [("red", 8), ("red", 4), ("white", 4)])
        result = asyncio.run(compare(db, OfflineProvider()))
        assert result.text == "赤は12本、白は4本です。"
        print(result.text)
