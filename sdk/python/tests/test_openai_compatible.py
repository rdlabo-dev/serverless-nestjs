"""Run against the installed wheel. No paid calls."""

import json
import unittest
from pathlib import Path
from typing import TypedDict
from unittest.mock import patch

from agent_inside import Agent, Metered, ProviderFailure
from agent_inside.providers import openai_compatible


def call(name, args):
    return {"id": "call1", "type": "function", "function": {"name": name, "arguments": args}}


def reply(message, reason="tool_calls"):
    return (
        200,
        {
            "choices": [{"message": message, "finish_reason": reason}],
            "usage": {"total_tokens": 10, "prompt_tokens": 8, "completion_tokens": 2, "cost": "0.01"},
        },
        None,
    )


class TransportTest(unittest.IsolatedAsyncioTestCase):
    async def test_fractional_retry_delay(self):
        from unittest.mock import AsyncMock, Mock

        from agent_inside.providers import _post

        response = Mock(status_code=429, headers={"retry-after": "0.25"})
        response.json.return_value = {}
        with patch.dict("sys.modules", httpx=Mock()):
            _, _, delay = await _post(
                "https://example.org", "test", {}, AsyncMock(post=AsyncMock(return_value=response))
            )
        self.assertEqual(delay, 250)


class CompatibleTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.provider = openai_compatible(
            base_url="https://example.org/v1/", api_key="test", model="gen", reviewer="judge"
        )
        mock = patch("agent_inside.providers._post")
        self.post = mock.start()
        self.addCleanup(mock.stop)

    async def test_business_date_reaches_generation_and_review_only_for_this_turn(self):
        dates = []

        def reservations(date: str) -> int:
            dates.append(date)
            return 7

        accept = reply({"tool_calls": [call("decide", '{"choice":"accept"}')]})
        self.post.side_effect = [
            reply({"tool_calls": [call("reservations", '{"date":"2026-12-20"}')]}),
            accept,
            reply({"content": "7"}, "stop"),
            accept,
            reply({"content": "Which date?"}, "stop"),
            accept,
        ]
        thread = Agent(self.provider, tools=[reservations]).start_thread()
        facts = "Business date: 2026-12-19 (Saturday). Weeks start Monday."
        result = await thread.run("明日の予約は何件？", instructions=facts)
        self.assertEqual(result.text, "7")
        await thread.run("明日は？")
        self.assertEqual(dates, ["2026-12-20"])
        messages = [request.args[2]["messages"] for request in self.post.call_args_list]
        self.assertEqual(len(messages), 6)
        for turn in messages[:4]:
            self.assertEqual(turn[0]["role"], "system")
            self.assertIn(facts, turn[0]["content"])
            self.assertNotIn(facts, str(turn[1:]))
        self.assertNotIn(facts, str(messages[4:]))

    async def test_invalid_instructions_fail_before_inference(self):
        with self.assertRaisesRegex(TypeError, "instructions"):
            await Agent(self.provider).run("Today?", instructions={"date": "2026-12-19"})
        self.post.assert_not_called()

    async def test_parallel_hint_tracks_the_turn_limit(self):
        def stock(sku: str):
            return 1

        for limit in (None, 3):
            self.post.side_effect = [
                reply({"content": "done"}, "stop"),
                reply({"tool_calls": [call("decide", '{"choice":"accept"}')]}),
            ]
            await Agent(self.provider, tools=[stock]).run("stock", max_steps=1, max_parallel_reads=limit)
            generation, review = [r.args[2] for r in self.post.call_args_list]
            self.assertEqual(generation["parallel_tool_calls"], limit == 3)
            self.assertFalse(review["parallel_tool_calls"])
            self.post.reset_mock()

    async def test_reviewed_stock(self):
        def stock(sku: str) -> int:
            """Count stock for a product."""
            self.assertEqual(sku, "red")
            return 12

        class Store(TypedDict):
            storeId: str
            name: str
            id: str

        def stores() -> list[Store]:
            return []

        def tags() -> list[str]:
            return []

        accept = reply({"tool_calls": [call("decide", '{"choice":"accept"}')]})
        self.post.side_effect = [
            reply({"tool_calls": [call("stock", '{"sku":"red"}')]}),
            accept,
            reply({"content": "12 bottles"}, "stop"),
            accept,
        ]
        result = await Agent(self.provider, tools=[stores, stock, tags]).run("Red stock?")
        self.assertEqual(result.text, "12 bottles")
        self.assertEqual(result.usage.total_tokens, 40)
        self.assertEqual(result.usage.input_tokens, 32)
        self.assertEqual(result.usage.output_tokens, 8)
        self.assertEqual(result.usage.cost, 0.04)
        bodies = [request.args[2] for request in self.post.call_args_list]
        self.assertEqual([b["model"] for b in bodies], ["gen", "judge"] * 2)
        self.assertIn("stock", [t["function"]["name"] for t in bodies[0]["tools"]])
        state = json.loads(bodies[1]["messages"][-1]["content"])
        fixture = Path(__file__).resolve().parents[3] / "test/fixtures/tool-contract/read-signatures.json"
        self.assertEqual(state["tools"], json.loads(fixture.read_text()))
        self.assertNotIn("outputSchema", state["tool"])
        self.assertIn("12", str(bodies[2]["messages"]))

    async def test_error_preserves_reported_usage(self):
        self.post.return_value = (
            429,
            {
                "error": {"message": "busy"},
                "usage": {"prompt_tokens": 7, "cost": "0.05"},
            },
            None,
        )
        result = await self.provider.generate("?", tools={}, history=[], tier="routine", system="test")
        self.assertIsInstance(result, Metered)
        self.assertEqual(result.value.status, 429)
        self.assertEqual(result.charge["inputTokens"], 7)
        self.assertEqual(result.charge["cost"], "0.05")
        self.assertIsNone(result.tokens)

    async def test_missing_total_preserves_cost_on_invalid_arguments(self):
        status, body, _ = reply({"tool_calls": [call("stock", "{")]})
        body["usage"] = {"cost": 0.03}
        self.post.return_value = status, body, None
        result = await self.provider.generate(
            "?",
            tools={"stock": {"parameters": {}, "description": ""}},
            history=[],
            tier="routine",
            system="test",
        )
        self.assertIsInstance(result.value, ProviderFailure)
        self.assertEqual(result.charge["cost"], 0.03)
        self.assertIsNone(result.tokens)

    async def test_stream_and_separate_reviewer(self):
        judge = openai_compatible(base_url="https://judge.example", api_key="other", model="review")
        self.post.side_effect = [
            reply({"content": "final answer"}, "stop"),
            reply({"tool_calls": [call("decide", '{"choice":"accept"}')]}),
        ]

        class Model:
            generate = self.provider.generate
            review = judge.review

        agent = Agent(Model())
        events = [event async for event in agent.run_streamed("White?", prior=[("Red?", "12")], run_id="run-1")]
        self.assertTrue(all(event["run_id"] == "run-1" for event in events))
        self.assertNotIn("final answer", str(events[:-1]))
        self.assertEqual(events[-1]["result"].text, "final answer")
        self.assertEqual(events[-1]["status"], "completed")
        a, b = self.post.call_args_list
        self.assertEqual(b.args[0], "https://judge.example/chat/completions")
        self.assertEqual(b.args[1], "other")
        self.assertEqual([m["role"] for m in a.args[2]["messages"]], ["system", "user", "assistant", "user"])
        self.assertNotIn("verdicts", str(b.args[2]["messages"]))

    async def test_review_failure_and_partial_cost(self):
        self.post.side_effect = [reply({"content": "draft"}, "stop"), (429, {"usage": {"cost": 0.03}}, 1000)]
        result = await Agent(model=self.provider).run("test")
        self.assertEqual(result.status, "error")
        self.assertEqual(result.error_code, "rate_limit")
        self.assertEqual(result.retry_after_ms, 1000)
        self.assertIsNone(result.usage.total_tokens)
        self.assertEqual(result.usage.cost, 0.04)
        self.assertIsNone(result.text)

    async def test_invalid_calls_and_verdicts(self):
        self.post.side_effect = [
            reply({"tool_calls": [call("stock", "{}")]}, "length"),
            reply({"tool_calls": [call("stock", "{")]}),
            reply({"tool_calls": [call("decide", '{"choice":"accept"}')]}),
        ]
        for _ in range(2):
            result = await self.provider.generate("?", tools={}, history=[], tier="routine", system="test")
            self.assertIsInstance(result, Metered)
            self.assertIsInstance(result.value, ProviderFailure)
        result = await self.provider.review(
            "?", {"text": "answer"}, tools={}, history=[], rubric={"criteria": {"retry": "retry"}}
        )
        self.assertIsInstance(result.value, ProviderFailure)


if __name__ == "__main__":
    unittest.main()
