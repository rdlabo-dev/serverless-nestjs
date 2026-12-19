"""Exercise the installed wheel over Streamable HTTP without a socket or API key."""

import asyncio
import json
import unittest
from typing import TypedDict
from unittest.mock import patch

import httpx2 as httpx
from agent_inside import Agent
from agent_inside.mcp import create_mcp_server
from mcp import Client, MCPError
from mcp.client.streamable_http import streamable_http_client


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

            granted = set(self.grants).intersection(scopes)
            return [tables, notes] if {"read", "staff"} <= granted else [tables] if "read" in granted else []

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
        return await self.client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": method, "params": params},
            headers={
                "Authorization": "Bearer " + token,
                "Accept": "application/json, text/event-stream",
                **headers,
            },
        )

    async def call(self, name, args, token="a"):
        response = await self.send("tools/call", {"name": name, "arguments": args}, token)
        self.assertEqual(response.status_code, 200, response.text)
        return response.json()["result"]

    async def test_sdk_resources_prompts_and_tool_metadata(self):
        from agent_inside import ToolKind, tool
        from mcp import types

        @tool(kind=ToolKind.READ, to_model_output=lambda row: row["public"])
        def stock():
            return {"public": 12, "cost": "private"}

        async def resources(ctx, params):
            return types.ListResourcesResult(resources=[types.Resource(uri="shop://stock", name="stock")])

        async def resource(ctx, params):
            return types.ReadResourceResult(contents=[types.TextResourceContents(uri=params.uri, text="12")])

        async def prompts(ctx, params):
            return types.ListPromptsResult(prompts=[types.Prompt(name="count")])

        async def prompt(ctx, params):
            return types.GetPromptResult(
                messages=[types.PromptMessage(role="user", content=types.TextContent(type="text", text="count"))]
            )

        app = create_mcp_server(
            "shop",
            title="Shop",
            tools=Agent(None, tools=[stock]),
            allowed_hosts=["test"],
            tool_metadata={"stock": {"title": "Inventory", "_meta": {"app/view": "card"}}},
            on_list_resources=resources,
            on_read_resource=resource,
            on_list_prompts=prompts,
            on_get_prompt=prompt,
        )
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as client,
        ):
            self.client = client

            async def fetch(method, **params):
                return (await self.send(method, params)).json()["result"]

            tool = (await fetch("tools/list"))["tools"][0]
            self.assertEqual(tool["title"], "Inventory")
            self.assertEqual(tool["_meta"]["app/view"], "card")
            self.assertNotIn("private", str(await self.call("stock", {})))
            self.assertEqual((await fetch("resources/list"))["resources"][0]["name"], "stock")
            self.assertEqual((await fetch("resources/read", uri="shop://stock"))["contents"][0]["text"], "12")
            self.assertEqual((await fetch("prompts/list"))["prompts"][0]["name"], "count")
            self.assertEqual((await fetch("prompts/get", name="count"))["messages"][0]["content"]["text"], "count")

    async def test_mixed_catalog_keeps_drafts_inert_and_hides_unversioned_writes(self):
        from agent_inside import ToolKind, tool

        @tool(kind=ToolKind.ACTION)
        def reserve():
            self.fail("unversioned write")

        @tool(kind=ToolKind.PROPOSAL)
        def edit(guests: int):
            self.fail("executed draft")

        def tables():
            return "available"

        agent = Agent(None, tools=[tables, edit, reserve])
        app = create_mcp_server("restaurant", tools=agent, allowed_hosts=["test"])
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as client,
            Client(streamable_http_client("https://test/mcp", http_client=client)) as mcp,
        ):
            self.assertEqual([t.name for t in (await mcp.list_tools()).tools], ["tables", "edit"])
            result = await mcp.call_tool("edit", {"guests": 4})
            self.assertEqual(result.structured_content, {"proposal": {"name": "edit", "args": {"guests": 4}}})
            with self.assertRaises(MCPError):
                await mcp.call_tool("reserve", {})

    async def test_request_catalog_can_reuse_the_versioned_agents_functions(self):
        from agent_inside import ToolKind, tool

        def tables():
            return "available"

        @tool(kind=ToolKind.ACTION, preview=tables)
        def reserve(*, expected_version):
            self.fail("writes require the host journal")

        tools = [tables, reserve]
        Agent(None, tools=tools, contract_version="v1")
        app = create_mcp_server("restaurant", tools=lambda request: tools, allowed_hosts=["test"])
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as client,
            Client(streamable_http_client("https://test/mcp", http_client=client)) as mcp,
        ):
            self.assertEqual([t.name for t in (await mcp.list_tools()).tools], ["tables"])
            with self.assertRaises(MCPError):
                await mcp.call_tool("reserve", {})

    async def test_chat_preview_is_not_an_mcp_read(self):
        from agent_inside import ToolKind, tool

        def quote():
            self.fail("A chat-only preview must not run through MCP")

        @tool(kind=ToolKind.ACTION, preview=quote)
        def reserve(*, expected_version):
            self.fail("No write")

        agent = Agent(None, tools=[reserve], contract_version="v1")
        app = create_mcp_server("restaurant", tools=agent, allowed_hosts=["test"])
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://test") as client,
            Client(streamable_http_client("https://test/mcp", http_client=client)) as mcp,
        ):
            self.assertFalse((await mcp.list_tools()).tools)
            with self.assertRaises(MCPError):
                await mcp.call_tool("preview_reserve", {})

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

    async def test_versioned_action_requires_host_approval_and_recovers_after_disconnect(self):
        from agent_inside import ToolKind, tool

        state = {"revision": "internal", "allowed": True, "approved": False}
        writes = []

        class Journal:
            saved = None

            def load(self):
                return self.saved

            def pending(self, record):
                if self.saved and self.saved["state"] == "claimed":
                    return False
                self.saved = record
                return True

            def claim(self, record):
                if self.saved != {**record, "state": "pending"}:
                    return False
                self.saved = record
                return {"claimed": record, "valid": True, "revision": state["revision"], "authorized": True}

            def reconcile(self, call):
                return (
                    {"status": "completed", "text": "private receipt"}
                    if writes and state.get("online")
                    else {"status": "unknown"}
                )

        journal = Journal()

        def preview(guests: int, note, *, context):
            self.assertIsNone(note)
            return {
                "summary": "Change",
                "changes": {"guests": {"after": guests}},
                "revision": context["revision"],
            }

        @tool(kind=ToolKind.READ, enabled=lambda ctx: ctx.get("view", True))
        def estimate(guests: int, note: str | None = None, *, context):
            return {"summary": preview(guests, note, context=context)["summary"]}

        @tool(kind=ToolKind.ACTION, enabled=lambda ctx: ctx["allowed"], preview=preview)
        def update(guests: int, note: str | None = None, *, context, expected_version):
            """Update seats."""
            self.assertIs(context, state)
            self.assertEqual(expected_version, context["revision"])
            writes.append(guests)
            raise OSError("connection lost")

        def approve(record, *, context):
            if not context["approved"] or record != journal.saved:
                return False
            return {"approved": record, "authorized": True, "valid": True, "revision": context["revision"]}

        agent = Agent(
            None,
            tools=[estimate, update],
            approve=approve,
            contract_version="1",
        )
        app = create_mcp_server(
            "test",
            tools=agent,
            context=lambda req: state,
            allowed_hosts=["test"],
            operation=lambda req, name, args: ("booking-1", journal),
        )
        transport = httpx.ASGITransport(app=app)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=transport, base_url="https://test") as client,
        ):
            self.client = client
            args = {"guests": 4}
            offered = (await self.send("tools/list", {})).json()["result"]["tools"]
            self.assertEqual(
                {t["name"]: t["annotations"]["readOnlyHint"] for t in offered},
                {"update": False, "estimate": True},
            )
            state["view"] = False
            denied = await self.send("tools/call", {"name": "estimate", "arguments": args})
            self.assertEqual(denied.json()["error"], {"code": -32602, "message": "Unknown tool"})
            state["view"] = True
            quote = await self.call("estimate", args)
            self.assertEqual(quote["structuredContent"]["summary"], "Change")
            self.assertNotIn("internal", str(quote))
            self.assertIsNone(journal.saved)
            self.assertTrue((await self.call("update", {**args, "context": {}}))["isError"])
            self.assertEqual((await self.call("update", args))["structuredContent"]["status"], "confirmation_required")
            checks = []

            async def recheck(ctx, params):
                from mcp import types

                checks.append(params.message)
                return types.ElicitResult(action="accept", content={"recheck": True})

            transport = streamable_http_client("https://test/mcp", http_client=client)
            async with Client(transport, elicitation_callback=recheck) as peer:
                await peer.list_tools()
                result = await peer.call_tool("update", args)
                self.assertEqual(result.structured_content, {"status": "confirmation_required"})
                self.assertEqual(len(checks), 1)
                self.assertEqual(writes, [])
            state["approved"] = True
            state["allowed"] = False
            self.assertEqual(
                (await self.send("tools/call", {"name": "update", "arguments": args})).json()["error"]["code"],
                -32602,
            )
            state.update(allowed=True, revision="v2")
            self.assertEqual((await self.call("update", args))["structuredContent"]["status"], "confirmation_required")
            self.assertEqual(writes, [])
            self.assertTrue((await self.call("update", {"guests": 5}))["isError"])
            uncertain = await self.call("update", args)
            self.assertTrue(uncertain["isError"])
            self.assertEqual(uncertain["structuredContent"], {"status": "outcome_unknown"})
            self.assertEqual(writes, [4])
            state["online"] = True
            for _ in range(2):
                reply = await self.call("update", args)
                self.assertEqual(reply["structuredContent"], {"status": "completed"})
                self.assertNotIn("private", str(reply))
            self.assertEqual(writes, [4])

    @patch.object(Agent, "__init__", side_effect=AssertionError("Direct reads need no chat agent"))
    async def test_isolation_and_direct_calls(self, _agent_init):
        async with self.app.router.lifespan_context(self.app):
            self.assertEqual((await self.send("tools/list", {}, "bad")).json()["result"]["tools"], [])
            self.assertEqual((await self.send("tools/list", {}, Origin="https://other")).status_code, 403)
            for name in ("notes", "unknown"):
                denied = await self.send("tools/call", {"name": name, "arguments": {}})
                self.assertEqual(denied.json()["error"], {"code": -32602, "message": "Unknown tool"})
            for args in (
                {},
                {"guests": True},
                {"guests": 4.0},
                {"guests": 2**53},
                {"guests": 4, "venue": "South"},
            ):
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
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=transport, base_url="https://test") as client,
        ):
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
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=transport, base_url="https://test") as client,
        ):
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
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=transport, base_url="https://test") as client,
        ):
            self.client = client
            result = await self.send("tools/list", {})
            self.assertEqual(result.json()["error"], {"code": -32603, "message": "Tool catalog unavailable"})

    async def test_fail_closed_catalog(self):
        self.assertEqual(self.tools_for("North", []), [])
        self.grants.clear()
        self.assertEqual(self.tools_for("North", ["read"]), [])

    async def test_private_failures_and_shared_rate_limit(self):
        def lookup(key: str):
            self.calls.append(key)
            if key == "fail":
                raise ValueError("private details")
            return {"data": "x" * (1024 * 1024) if key == "big" else key}

        app = create_mcp_server("test", tools=lambda request: [lookup], allowed_hosts=["test"], max_calls_per_second=2)
        transport = httpx.ASGITransport(app=app)
        async with (
            app.router.lifespan_context(app),
            httpx.AsyncClient(transport=transport, base_url="https://test") as client,
        ):
            self.client = client
            with patch("agent_inside.mcp.monotonic", side_effect=[1, 1, 1, 2]):
                for key, message in (
                    ("fail", "Tool failed"),
                    ("big", "Result too large"),
                    ("skip", "Rate limit exceeded"),
                ):
                    result = await self.call("lookup", {"key": key})
                    self.assertTrue(result["isError"])
                    self.assertEqual(result["content"][0]["text"], message)
                    self.assertNotIn("structuredContent", result)
                self.assertEqual((await self.call("lookup", {"key": "ok"}))["structuredContent"], {"data": "ok"})
            self.assertEqual(self.calls, ["fail", "big", "ok"])


if __name__ == "__main__":
    unittest.main()
