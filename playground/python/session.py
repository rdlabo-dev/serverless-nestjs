import importlib
import json
from dataclasses import asdict
from time import perf_counter

from agent_inside import Agent, Metered


class Session:
    def __init__(self, source, infer=None):
        self.source = source
        self.infer = infer
        module = importlib.import_module(source)
        agent = Agent(self, tools=module.tools, actions=getattr(module, "actions", []))
        self.thread = agent.start_thread()
        # Static preview of the modern protocol's read definitions. No MCP requests.
        self.definitions = json.dumps(
            [
                dict(
                    name=name,
                    description=spec["description"],
                    inputSchema=spec["parameters"],
                    outputSchema=spec.get("outputSchema"),
                    annotations={"readOnlyHint": True},
                )
                for name, spec in agent._tools.items()
                if spec["kind"] == "read"
            ]
        )

    async def request(self, **data):
        reply = json.loads(await self.infer(json.dumps(data)))
        return Metered(reply["value"], reply["tokens"])

    async def generate(self, question, *, tools, history, system, tier):
        self.trace["model"] = [
            dict(name=name, description=tool["description"], inputSchema=tool["parameters"])
            for name, tool in tools.items()
        ]
        results = history[-1].get("results") if history else None
        if results:
            self.trace["result"] = results[0]
        if self.infer is not None:
            return await self.request(
                question=question, history=history, tools=self.trace["model"], system=system, tier=tier
            )
        if self.source == "walkthrough" and question == "Use six":
            text = "Six bottles would remain."
        elif self.source == "walkthrough" and question == "Cases":
            text = "Two cases of six cover the order."
        elif not results:
            args = {"sku": "blue"} if self.correct and not self.trace["reviews"] else self.args
            return Metered({"calls": [{"name": self.name, "args": args}]}, 7)
        elif self.source == "tables":
            text = " or ".join(results[0]) if results[0] else "No tables available tonight."
        elif self.name == "shortage":
            text = f"{results[0]['sku']}: {results[0]['missing']} more needed."
        else:
            text = f"{results[0]['count']} {self.args['sku']} bottles in stock."
        return Metered({"text": text}, 7)

    async def review(self, question, proposal, *, rubric, tools, history):
        if "args" in proposal:
            self.trace["args"] = proposal["args"]
        state = dict(question=question, proposal=proposal, history=history)
        if self.infer is None:
            wrong = self.correct and proposal.get("args", {}).get("sku") == "blue"
            verdict = Metered("arguments" if wrong else "accept", 1)
        else:
            verdict = await self.request(state=state, rubric=rubric, tools=self.trace["model"])
        self.trace["reviews"].append(dict(state=state, decision=verdict.value, rubric=rubric))
        return verdict

    async def ask(self, question, args, name):
        self.args, self.name = json.loads(args), name
        guide = self.source == "walkthrough"
        self.correct = guide and question in ("Check red", "How many red bottles are in stock?")
        if (
            guide
            and question == "Use six"
            and not any(answer == "12 red bottles in stock." for _, answer in self.thread.snapshot()["prior"])
        ):
            return "null"
        self.trace = dict(model=[], reviews=[], events=[])
        routing = {"needsReasoning": True} if guide and question == "Cases" else None
        started = {}

        def observe(event):
            kind = event["type"].split(".")[0]
            key = (kind, event.get("stepId"))
            if event["type"].endswith(".started"):
                started[key] = perf_counter()
            elif event["type"].endswith(".completed") and key in started:
                event["durationMs"] = (perf_counter() - started.pop(key)) * 1000
            self.trace["events"].append(event)

        reply = await self.thread.run(
            question,
            routing=routing,
            max_steps=5,
            max_tokens=0 if guide and question == "Budget" else 12000,
            on_event=observe,
        )
        for event in self.trace["events"]:
            if event["type"] == "run.completed":
                event["totalTokens"] = reply.usage.total_tokens
        answer = reply.text or {
            "confirmation_required": "Confirmation required. No action taken.",
            "budget_exceeded": "Budget exhausted before generation.",
        }.get(reply.finish_reason, "Run failed. Check provider settings or start a new conversation.")
        self.trace.update(answer=answer, finishReason=reply.finish_reason, usage=asdict(reply.usage))
        return json.dumps(self.trace)
