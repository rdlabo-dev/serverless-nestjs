"""Use the installed wheel as a client of the shared offline replays."""

import asyncio
import json
import sys

from agent_inside import Agent, Metered, ToolKind, tool


async def replay(case):
    charges = iter(case["charges"])
    approvals = []
    prompts, rubrics = [], []
    calls, reviewed, generations, evidence, offered = [], [], [], [], []

    async def stock(sku: str) -> int:
        calls.append("stock:" + sku)
        return 12 if sku == "red" else 4

    @tool(kind=ToolKind.ACTION)
    async def reserve(sku: str) -> str:
        calls.append("reserve:" + sku)
        return f"Reserved {sku}."

    class Provider:
        def classify(self, question):
            return Metered(None, **next(charges))

        def generate(self, question, *, history, tier, tools, system):
            prompts.append(system)
            if history and "results" in history[-1]:
                evidence.append(history[-1]["results"])
            offered.append(list(tools))
            generations.append(tier)
            return Metered(case["steps"][len(generations) - 1], **next(charges))

        def review(self, question, proposal, **context):
            rubrics.append(json.dumps(context["rubric"], ensure_ascii=False, separators=(",", ":")))
            reviewed.append(
                proposal["text"] if "text" in proposal else proposal["name"] + ":" + proposal["args"]["sku"]
            )
            return Metered(case["reviews"][len(reviewed) - 1][1], **next(charges))

    def approve(name, args):
        approvals.append({"name": name, "args": args})
        return case.get("approved")

    agent = Agent(Provider(), tools=[stock, reserve], approve=approve)
    agent._replay_answer_review = True
    result = await agent.run(
        case["question"],
        max_parallel_reads=2,
        max_steps=case.get("maxSteps"),
        max_tokens=case.get("maxTokens"),
    )
    if result.finish_reason == "max_steps":
        assert result.error_code == "exhausted"
    outcome = {"complete": result.text} if result.finish_reason == "completed" else {"stop": result.finish_reason}
    return dict(
        approvals=approvals,
        prompts=prompts,
        rubrics=rubrics,
        calls=calls,
        reviewed=reviewed,
        offered=offered,
        generations=generations,
        evidence=evidence,
        totalTokens=result.usage.total_tokens,
        cost=result.usage.cost,
        outcome=outcome,
        finishReason=result.finish_reason,
        text=result.text,
    )


async def main():
    print(json.dumps([await replay(case) for case in json.load(sys.stdin)]))


asyncio.run(main())
