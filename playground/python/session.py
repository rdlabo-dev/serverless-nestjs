import importlib
import json
from dataclasses import asdict
from time import perf_counter

from agent_inside import Agent, Metered
from agent_inside._mcp_tools import tool_fields


class WalkthroughJournal:
    """Each scripted turn stops at confirmation. No approval or commit is available."""

    def load(self):
        return None

    def pending(self, record):
        self.record = record
        return True


class Session:
    def __init__(self, source, infer=None):
        self.source = source
        self.infer = infer
        module = importlib.import_module(source)
        agent = Agent(self, tools=module.tools, contract_version="1" if source == "walkthrough" else None)
        self.thread = agent.start_thread()

    async def definitions(self):
        operations = self.thread._agent._operations
        return json.dumps(
            [
                dict(**tool_fields(operations, name), annotations={"readOnlyHint": True})
                for name, spec in operations.mcp_specs()
                if spec["kind"] == "read" and await operations.allowed(name, None)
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
        if self.call.get("needsStock") and not any(row.get("assistant") == self.call["stockAnswer"] for row in history):
            raise ValueError("Missing history")
        if self.call.get("response"):
            text = self.call["response"]
        elif not results:
            args = (
                {"sku": self.call["wrongSku"]} if self.call.get("wrongSku") and not self.trace["reviews"] else self.args
            )
            return Metered({"calls": [{"name": self.name, "args": args}]}, 7)
        elif self.source == "tables":
            text = " or ".join(results[0]) if results[0] else "No tables available tonight."
        elif self.name == "preview_reserve":
            after = results[0]["changes"]["available"]["after"]
            text = f"Reserving one would leave {after} bottles. Nothing was saved."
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
            wrong = self.call.get("wrongSku") and proposal.get("args", {}).get("sku") == self.call["wrongSku"]
            verdict = Metered("arguments" if wrong else "accept", 1)
        else:
            verdict = await self.request(state=state, rubric=rubric, tools=self.trace["model"])
        self.trace["reviews"].append(dict(state=state, decision=verdict.value, rubric=rubric))
        return verdict

    def classify(self, question):
        return {"needsReasoning": True} if self.call.get("reasoning") else None

    async def ask(self, question, call="{}"):
        self.call = json.loads(call)
        self.args, self.name = self.call.get("args"), self.call.get("name")
        self.trace = dict(model=[], reviews=[], events=[])
        started = {}

        def observe(event):
            kind = event["type"].split(".")[0]
            key = (kind, event.get("stepId"))
            if event["type"].endswith(".started"):
                started[key] = perf_counter()
            elif event["type"].endswith(".completed") and key in started:
                event["durationMs"] = (perf_counter() - started.pop(key)) * 1000
            self.trace["events"].append(event)

        journal = WalkthroughJournal() if self.source == "walkthrough" else None
        reply = await self.thread.run(
            question,
            max_steps=5,
            max_tokens=0 if self.call.get("exhausted") else 12000,
            on_event=observe,
            **(dict(journal=journal, operation="demo") if journal else {}),
        )
        for event in self.trace["events"]:
            if event["type"] == "run.completed":
                event["totalTokens"] = reply.usage.total_tokens
        if journal and reply.finish_reason == "confirmation_required":
            preview = journal.record["previewResult"]
            self.trace["result"] = {key: preview[key] for key in ("summary", "changes")}
        answer = reply.text or {
            "confirmation_required": "Confirmation required. No action taken.",
            "budget_exceeded": "Budget exhausted before generation.",
        }.get(reply.finish_reason, "Run failed. Check provider settings or start a new conversation.")
        self.trace.update(answer=answer, finishReason=reply.finish_reason, usage=asdict(reply.usage))
        return json.dumps(self.trace)
