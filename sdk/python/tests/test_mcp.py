"""Exercise the installed wheel over Streamable HTTP without a socket or API key."""
import asyncio
import json
import unittest
from typing import TypedDict
from unittest.mock import patch

import httpx2 as httpx
from mcp import Client, MCPError
from mcp.client.streamable_http import streamable_http_client

from agent_inside import Agent, authorized_tools
from agent_inside.mcp import create_mcp_server


class SharedTools(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = []
        self.lookups = 0
        self.grants = ["read", "staff"]

        def tools_for(venue, scopes):
            async def tables(guests: int, terrace: bool | None = None) -> list[str]:
                """Find tables tonight"""
                await asyncio.sleep(0)
                self.calls.append((venue, guests, terrace))
                return [venue, "7 pm"]

            def notes():
                """Private staff notes"""
                raise AssertionError("private")

            return authorized_tools({tables: ["read"], notes: ["read", "staff"]},
                                    current=self.grants, scopes=scopes)

        self.tools_for = tools_for

        async def resolve(request):
            # Synthetic credentials only. Production uses verified identity and scopes.
            self.lookups += 1
            venue = {"Bearer a": "North", "Bearer b": "South"}.get(request.headers.get("authorization"))
            return tools_for(venue, ["read"]) if venue else []

        self.app = create_mcp_server("restaurant", tools=resolve, allowed_hosts=["test"])
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url="https://test")
        self.addAsyncCleanup(self.client.aclose)

    async def send(self, method, params, token="a", **headers):
        return await self.client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
                                      headers={"Authorization": "Bearer " + token,
                                               "Accept": "application/json, text/event-stream", **headers})

    async def call(self, name, args, token="a"):
        response = await self.send("tools/call", {"name": name, "arguments": args}, token)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["result"]

    async def test_chat_and_official_client(self):
        async with self.app.router.lifespan_context(self.app):
            class Model:
                def generate(model, question, *, history, tools, **kwargs):
                    if not history:
                        self.schema = tools["tables"]["parameters"]
                        self.assertIn("notes", tools)
                        return {"calls": [{"name": "tables", "args": {"guests": 4}}]}
                    return {"text": " ".join(history[-1]["results"][0])}

                def review(model, *args, **kwargs):
                    return "accept"

            agent = Agent(Model(), tools=self.tools_for("North", self.grants))
            result = await agent.run("A table for four tonight?")
            self.assertEqual(result.text, "North 7 pm")
            self.client.headers["Authorization"] = "Bearer a"
            transport = streamable_http_client("https://test/mcp", http_client=self.client)
            async with Client(transport) as client:
                self.assertEqual(client.protocol_version, "2026-07-28")
                tools = (await client.list_tools()).tools
                self.assertEqual([t.name for t in tools], ["tables"])
                self.assertEqual(tools[0].input_schema, self.schema)
                self.assertEqual(tools[0].output_schema, {"type": "array", "items": {"type": "string"}})
                before = self.lookups
                reply = await client.call_tool("tables", {"guests": 4})
                self.assertEqual(self.lookups, before + 1)
                self.assertEqual(reply.structured_content, ["North", "7 pm"])
                self.assertEqual(json.loads(reply.content[0].text), reply.structured_content)
                self.grants.clear()
                with self.assertRaises(MCPError):
                    await client.call_tool("tables", {"guests": 4})
                self.assertEqual((await client.list_tools()).tools, [])
            self.assertEqual(self.calls, [("North", 4, None)] * 2)

    async def test_isolation_and_direct_calls(self):
        async with self.app.router.lifespan_context(self.app):
            self.assertEqual((await self.send("tools/list", {}, "bad")).json()["result"]["tools"], [])
            self.assertEqual((await self.send("tools/list", {}, Origin="https://other")).status_code, 403)
            for name in ("notes", "unknown"):
                denied = await self.send("tools/call", {"name": name, "arguments": {}})
                self.assertEqual(denied.json()["error"], {"code": -32602, "message": "Unknown tool"})
            for args in ({}, {"guests": True}, {"guests": 4.0}, {"guests": 2**53}, {"guests": 4, "venue": "South"}):
                self.assertTrue((await self.call("tables", args))["isError"])
            self.assertEqual(self.calls, [])
            replies = await asyncio.gather(*(self.call("tables", {"guests": 4}, token) for token in ("a", "b")))
            self.assertEqual([r["structuredContent"]["result"][0] for r in replies], ["North", "South"])
            self.assertEqual(len(self.calls), 2)

    async def test_legacy_nullable_record_preserves_the_existing_wire_shape(self):
        class Price(TypedDict):
            value: int

        def price(available: bool) -> Price | None:
            return {"value": 12} if available else None

        app = create_mcp_server("test", tools=lambda _: [price], allowed_hosts=["test"])
        transport = httpx.ASGITransport(app=app)
        async with app.router.lifespan_context(app), httpx.AsyncClient(transport=transport, base_url="https://test") as client:
            self.client = client
            tool = (await self.send("tools/list", {})).json()["result"]["tools"][0]
            record, missing = tool["outputSchema"]["anyOf"]
            self.assertEqual(record["required"], ["value"])
            self.assertEqual(missing["properties"]["result"], {"type": "null"})
            self.assertEqual((await self.call("price", {"available": True}))["structuredContent"], {"value": 12})
            self.assertEqual((await self.call("price", {"available": False}))["structuredContent"], {"result": None})

    async def test_mismatched_result_never_reaches_the_client(self):
        class Slot(TypedDict):
            time: str

        def tables() -> list[Slot]:
            return [{"time": "19:00", "guest": "private"}]

        app = create_mcp_server("test", tools=lambda _: [tables], allowed_hosts=["test"])
        transport = httpx.ASGITransport(app=app)
        async with app.router.lifespan_context(app), httpx.AsyncClient(transport=transport, base_url="https://test") as client:
            self.client = client
            schema = (await self.send("tools/list", {})).json()["result"]["tools"][0]["outputSchema"]
            self.assertEqual(schema["properties"]["result"]["type"], "array")
            result = await self.call("tables", {})
            self.assertTrue(result["isError"])
            self.assertNotIn("private", str(result))

    async def test_catalog_failure_keeps_private_details_out_of_responses(self):
        def resolve(request):
            raise RuntimeError("private details")

        app = create_mcp_server("test", tools=resolve, allowed_hosts=["test"])
        transport = httpx.ASGITransport(app=app)
        async with app.router.lifespan_context(app), httpx.AsyncClient(transport=transport, base_url="https://test") as client:
            self.client = client
            result = await self.send("tools/list", {})
            self.assertEqual(result.json()["error"], {"code": -32603, "message": "Tool catalog unavailable"})

    async def test_fail_closed_catalog(self):
        def stock():
            return 12

        self.assertEqual(authorized_tools({stock: []}, current=[], scopes=[]), [])
        self.assertEqual(authorized_tools({stock: ["read"]}, current=["read"], scopes=[]), [])
        self.assertEqual(authorized_tools({stock: ["read"]}, current=[], scopes=["read"]), [])

    async def test_private_failures_and_shared_rate_limit(self):
        def lookup(key: str):
            self.calls.append(key)
            if key == "fail":
                raise ValueError("private details")
            return {"data": "x" * (1024 * 1024) if key == "big" else key}

        app = create_mcp_server("test", tools=lambda request: [lookup], allowed_hosts=["test"],
                                max_calls_per_second=2)
        transport = httpx.ASGITransport(app=app)
        async with app.router.lifespan_context(app), httpx.AsyncClient(transport=transport, base_url="https://test") as client:
            self.client = client
            with patch("agent_inside.mcp.monotonic", side_effect=[1, 1, 1, 2]):
                for key, message in (("fail", "Tool failed"), ("big", "Result too large"), ("skip", "Rate limit exceeded")):
                    result = await self.call("lookup", {"key": key})
                    self.assertTrue(result["isError"])
                    self.assertEqual(result["content"][0]["text"], message)
                    self.assertNotIn("structuredContent", result)
                self.assertEqual((await self.call("lookup", {"key": "ok"}))["structuredContent"], {"data": "ok"})
            self.assertEqual(self.calls, ["fail", "big", "ok"])


if __name__ == "__main__":
    unittest.main()
