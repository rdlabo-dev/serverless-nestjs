"""Offline journey through the installed Python wheel and shared Rust turn."""

import json
import unittest
from unittest.mock import patch

from agent_inside import Agent
from agent_inside.providers import openai_compatible


def proposal(name, **arguments):
    function = {"name": name, "arguments": json.dumps(arguments)}
    call = {"id": "c", "type": "function", "function": function}
    return 200, {"choices": [{"finish_reason": "tool_calls", "message": {"tool_calls": [call]}}]}, None


def answer(text):
    return 200, {"choices": [{"finish_reason": "stop", "message": {"content": text}}]}, None


class IntentSources(unittest.IsolatedAsyncioTestCase):
    async def journey(self, question, verdict, continuation):
        reads = []

        def quote(booking: str, guests: int):
            """Estimate the total for a booking and party size."""
            reads.append((booking, guests))
            return 15500

        provider = openai_compatible(base_url="https://example.invalid", api_key="test", model="test")
        with patch("agent_inside.providers._post") as post:
            post.side_effect = [
                proposal("quote", booking="K8", guests=3),
                proposal("decide", choice=verdict),
                *continuation,
            ]
            result = await Agent(provider, tools=[quote]).run(question)
        first, review, following = [call.args[2]["messages"] for call in post.call_args_list[:3]]
        reviewed = json.loads(review[-1]["content"])
        self.assertEqual(reviewed["question"], question)
        self.assertEqual(reviewed["proposal"]["args"], {"booking": "K8", "guests": 3})
        for messages in (first, following):
            self.assertEqual([m["content"] for m in messages if m["role"] == "user"], [question])
        return reads, result.text

    async def test_explicit_target(self):
        accept = proposal("decide", choice="accept")
        for verdict in ("retry", "arguments"):
            with self.subTest(verdict=verdict):
                reads, text = await self.journey(
                    "予約ID H8を3人にしたい。料金を確認して。",
                    verdict,
                    [
                        proposal("quote", booking="H8", guests=3),
                        accept,
                        answer("15,500円です。"),
                        accept,
                    ],
                )
                self.assertEqual(reads, [("H8", 3)])
                self.assertEqual(text, "15,500円です。")

    async def test_missing_target(self):
        reads, text = await self.journey(
            "3人にした場合の見積もりをお願い。",
            "clarify",
            [
                answer("予約IDを教えてください。"),
                proposal("decide", choice="accept"),
            ],
        )
        self.assertEqual(reads, [])
        self.assertEqual(text, "予約IDを教えてください。")


if __name__ == "__main__":
    unittest.main()
