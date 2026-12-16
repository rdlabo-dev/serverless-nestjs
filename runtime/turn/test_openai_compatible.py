"""Run against the installed wheel. No paid calls."""
import unittest
from unittest.mock import patch

from agent_inside import Agent, Metered, ProviderFailure
from agent_inside.providers import openai_compatible


def call(name, args):
    return {"id": "call1", "type": "function", "function": {"name": name, "arguments": args}}


def reply(message, reason="tool_calls"):
    return 200, {
        "choices": [{"message": message, "finish_reason": reason}],
        "usage": {"total_tokens": 10, "prompt_tokens": 8, "completion_tokens": 2, "cost": "0.01"},
    }


class CompatibleTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.provider = openai_compatible(base_url="https://example.org/v1/", api_key="test",
                                          model="gen", reviewer="judge")
        mock = patch("agent_inside.providers._post")
        self.post = mock.start()
        self.addCleanup(mock.stop)

    async def test_reviewed_stock(self):
        def stock(sku: str) -> int:
            """Count stock for a product."""
            self.assertEqual(sku, "red")
            return 12

        accept = reply({"tool_calls": [call("decide", '{"choice":"accept"}')]})
        self.post.side_effect = [
            reply({"tool_calls": [call("stock", '{"sku":"red"}')]}), accept,
            reply({"content": "12 bottles"}, "stop"), accept,
        ]
        result = await Agent(self.provider, tools=[stock]).run("Red stock?")
        self.assertEqual(result.text, "12 bottles")
        self.assertEqual(result.usage.total_tokens, 40)
        self.assertEqual(result.usage.input_tokens, 32)
        self.assertEqual(result.usage.output_tokens, 8)
        self.assertEqual(result.usage.cost, 0.04)
        bodies = [request.args[2] for request in self.post.call_args_list]
        self.assertEqual([b["model"] for b in bodies], ["gen", "judge"] * 2)
        self.assertEqual(bodies[0]["tools"][0]["function"]["name"], "stock")
        self.assertIn("12", str(bodies[2]["messages"]))

    async def test_error_preserves_reported_usage(self):
        self.post.return_value = (429, {
            "error": {"message": "busy"}, "usage": {"prompt_tokens": 7, "cost": "0.05"},
        })
        result = await self.provider.generate("?", tools={}, history=[], tier="routine", system="test")
        self.assertIsInstance(result, Metered)
        self.assertEqual(result.value.status, 429)
        self.assertEqual(result.charge["inputTokens"], 7)
        self.assertEqual(result.charge["cost"], "0.05")
        self.assertIsNone(result.tokens)

    async def test_missing_total_preserves_cost_on_invalid_arguments(self):
        status, body = reply({"tool_calls": [call("stock", "{")]})
        body["usage"] = {"cost": 0.03}
        self.post.return_value = status, body
        result = await self.provider.generate("?", tools={"stock": {"parameters": {}, "description": ""}},
                                              history=[], tier="routine", system="test")
        self.assertIsInstance(result.value, ProviderFailure)
        self.assertEqual(result.charge["cost"], 0.03)
        self.assertIsNone(result.tokens)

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
        result = await self.provider.review("?", {"text": "answer"}, tools={}, history=[],
                                            rubric={"criteria": {"retry": "retry"}})
        self.assertIsInstance(result.value, ProviderFailure)


if __name__ == "__main__":
    unittest.main()
