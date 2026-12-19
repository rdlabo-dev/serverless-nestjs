"""Replay the TypeScript lookup inputs through the installed Python SDK. No model calls."""

import asyncio
import json
import sys
from datetime import date
from pathlib import Path

from agent_inside import Agent


class Replay:
    def __init__(self, calls, text, instructions):
        self.instructions = instructions
        self.steps = iter(([{"calls": calls}] if calls else []) + [{"text": text}])

    def generate(self, question, **request):
        assert self.instructions in request["system"]
        return next(self.steps)

    def review(self, question, proposal, **request):
        assert self.instructions in request["rubric"]["instructions"]
        return "accept"


async def main():
    fixtures = Path(__file__).resolve().parents[2] / "test/fixtures/tool-contract/dates.v1.json"
    scenarios = json.loads(fixtures.read_text(encoding="utf-8"))
    rows = iter(sys.stdin)
    checks = 0
    for scenario in scenarios:
        prior = []
        for question, expected, *_ in scenario["turns"]:
            row = json.loads(next(rows))
            assert (row["source"], row["id"], row["question"]) == (
                "scripted",
                scenario["id"],
                question,
            )
            seen = []

            def reservations(date: str):
                seen.append(dict(date=date))

            def interval(start: str, end: str):
                seen.append(dict(start=start, end=end))

            def compare(left: str, right: str):
                seen.append(dict(left=left, right=right))

            tools = [] if scenario.get("catalog") == "none" else [reservations]
            if scenario.get("catalog") == "many":
                tools.extend([interval, compare])
            calls = []
            for read in row["reads"]:
                args = read["args"]
                name = "reservations" if "date" in args else "interval" if "start" in args else "compare"
                calls.append({"name": name, "args": args})
            instructions = row["instructions"]
            model = Replay(calls, row["text"], instructions)
            result = await Agent(model, tools=tools).run(question, prior=prior, instructions=instructions)
            assert seen == ([expected] if expected else []), (question, seen)
            assert result.text == row["text"]
            for args in seen:
                for value in args.values():
                    assert date.fromisoformat(value).isoformat() == value
            prior.append((question, result.text))
            checks += 1
    assert next(rows, None) is None
    print(f"Python ISO handoff passed for {checks} scripted turns")


if __name__ == "__main__":
    asyncio.run(main())
