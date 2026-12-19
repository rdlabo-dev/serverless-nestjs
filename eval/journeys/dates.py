"""Replay the TypeScript lookup inputs through the installed Python SDK. No model calls."""

import asyncio
import json
import sys
from datetime import date
from pathlib import Path

from agent_inside import Agent


class Replay:
    def __init__(self, calls, text):
        self.steps = iter(([{"calls": calls}] if calls else []) + [{"text": text}])

    def generate(self, question, **request):
        return next(self.steps)

    def review(self, question, proposal, **request):
        return "accept"


async def main():
    fixtures = Path(__file__).resolve().parents[2] / "test/fixtures/tool-contract/dates.v1.json"
    scenarios = json.loads(fixtures.read_text(encoding="utf-8"))
    rows = iter(sys.stdin)
    checks = 0
    for mode in ("context", "repeat", "bound"):
        for scenario in scenarios:
            prior = []
            for question, expected, *_ in scenario["turns"]:
                row = json.loads(next(rows))
                assert (row["source"], row["mode"], row["id"], row["question"]) == (
                    "scripted",
                    mode,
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
                calls = [
                    {"name": call["toolName"], "args": read["args"]}
                    for call, read in zip(row["calls"], row["reads"], strict=True)
                ]
                result = await Agent(Replay(calls, row["text"]), tools=tools).run(question, prior=prior)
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
