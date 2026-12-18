"""Offline journeys against the installed Python wheel."""
import asyncio
import unittest
from typing import TypedDict

from agent_inside import Agent, action


class Stock(TypedDict):
    count: int


class Model:
    def __init__(self, *steps):
        self.steps = iter(steps)
        self.requests = []

    def generate(self, question, **request):
        self.requests.append(request)
        return next(self.steps)

    def review(self, question, proposal, **kw):
        return "accept"


def quote(guests: int, *, context):
    return {"revision": context["revision"], "summary": "Change seats",
            "changes": {"guests": {"after": guests}}}


@action(preview=quote, preview_enabled=lambda ctx: ctx["view"])
def update(guests: int, *, expected_version, context):
    assert expected_version == context["revision"]
    context["writes"].append(guests)
    return "saved"


class Journeys(unittest.IsolatedAsyncioTestCase):
    async def test_preview_only(self):
        model = Model({"calls": [{"name": "preview_update", "args": {"guests": 4}}]}, {"text": "4 seats"})
        agent = Agent(model, actions=[update], contract_version="1", enabled=lambda name, ctx: name != "update")
        ctx = dict(revision="internal", view=True, writes=[])
        self.assertEqual((await agent.run("What if four?", context=ctx)).text, "4 seats")
        self.assertEqual(list(model.requests[0]["tools"]), ["preview_update"])
        self.assertNotIn("internal", str(model.requests))
        self.assertEqual(ctx["writes"], [])

    async def test_private_approval_preview_reuses_the_quote_without_publishing_it(self):
        class Journal:
            def load(self):
                return None

            def pending(self, record):
                self.record = record
                return True

        journal = Journal()
        model = Model({"calls": [{"name": "update", "args": {"guests": 4}}]})
        agent = Agent(model, actions=[update], contract_version="1")
        ctx = dict(revision="private", view=False, writes=[])
        result = await agent.run("Change to four", operation="change-1", journal=journal, context=ctx)
        self.assertEqual(result.finish_reason, "confirmation_required")
        self.assertEqual(list(model.requests[0]["tools"]), ["update"])
        self.assertEqual(journal.record["previewResult"], quote(4, context=ctx))
        self.assertEqual(ctx["writes"], [])

    async def test_revoked_before_read(self):
        ctx = {"allowed": True}

        def stock(*, context):
            self.fail("revoked")

        class Revoke(Model):
            def review(self, *args, **kwargs):
                ctx["allowed"] = False
                return "accept"

        agent = Agent(Revoke({"calls": [{"name": "stock", "args": {}}]}),
                      tools=[stock], enabled=lambda name, ctx: ctx["allowed"])
        with self.assertRaises(PermissionError):
            await agent.run("count", context=ctx)

    async def test_context_is_private_and_concurrent(self):
        async def stock(*, context):
            await asyncio.sleep(0)
            return context["count"]

        class Lookup:
            async def generate(self, question, *, tools, history, **kwargs):
                if not history:
                    assert "context" not in tools["stock"]["parameters"]["properties"]
                    return {"calls": [{"name": "stock", "args": {}}]}
                return {"text": str(history[-1]["results"][0])}

            def review(self, *args, **kwargs):
                return "accept"

        agent = Agent(Lookup(), tools=[stock])
        results = await asyncio.gather(*(agent.run("count", context={"count": n}) for n in (3, 8)))
        self.assertEqual([r.text for r in results], ["3", "8"])

    async def test_structured_thread(self):
        model = Model({"text": '{"count":3}'}, {"text": '{"count":"wrong"}'}, {"text": "3"}, {"text": "still 3"})
        agent = Agent(model)
        thread = agent.start_thread(scope="tenant-a")
        first = await thread.run("count", output=Stock)
        self.assertEqual(first.output, {"count": 3})
        self.assertIn("count", model.requests[0]["system"])
        with self.assertRaises(ValueError):
            await thread.run("again", output=Stock)
        with self.assertRaises(PermissionError):
            agent.resume_thread(thread.snapshot(), scope="tenant-b")
        resumed = agent.resume_thread(thread.snapshot(), scope="tenant-a")
        self.assertEqual(resumed.id, thread.id)
        async for event in resumed.stream("repeat"):
            if "result" in event:
                self.assertEqual(event["result"].text, "3")
                followup = await asyncio.wait_for(resumed.run("once more"), 1)
                self.assertEqual(followup.text, "still 3")
        self.assertEqual(len(resumed.snapshot()["prior"]), 3)
        self.assertIn('{"count":3}', str(model.requests[-1]["history"]))
        self.assertNotIn("wrong", str(model.requests[-1]["history"]))

if __name__ == "__main__":
    unittest.main()
