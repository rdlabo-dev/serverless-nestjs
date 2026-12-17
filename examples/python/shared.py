"""Share a read between chat and an in-process MCP client. No API key or network."""
import asyncio

import httpx2
from mcp import Client
from mcp.client.streamable_http import streamable_http_client

from agent_inside import Agent, authorized_tools
from agent_inside.mcp import create_mcp_server


def tables(guests: int) -> list[str]:
    """Find tables tonight"""
    if guests < 1:
        raise ValueError("Expected at least one guest")
    if guests > 6:
        return []
    return ["7 pm", "8 pm"] if guests <= 4 else ["8 pm"]


def tools_for(scopes):
    return authorized_tools({tables: ["tables.read"]}, current=["tables.read"], scopes=scopes)


class OfflineModel:
    def generate(self, question, *, history, **kwargs):
        if not history:
            return {"calls": [{"name": "tables", "args": {"guests": 4}}]}
        return {"text": " or ".join(history[-1]["results"][0])}

    def review(self, *args, **kwargs):
        return "accept"


async def main():
    agent = Agent(OfflineModel(), tools=tools_for(["tables.read"]))
    result = await agent.run("A table for four tonight?")
    assert result.finish_reason == "completed"
    print("Chat:", result.text)

    # A single public venue. Private services must use verified request identity.
    app = create_mcp_server("restaurant", tools=lambda request: tools_for(["tables.read"]),
                            allowed_hosts=["demo.test"])
    async with app.router.lifespan_context(app):
        async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app)) as http:
            async with Client(streamable_http_client("https://demo.test/mcp", http_client=http)) as client:
                reply = await client.call_tool("tables", {"guests": 4})
                assert not reply.is_error and reply.structured_content == ["7 pm", "8 pm"]
                answer = " or ".join(reply.structured_content)
                assert answer == result.text
                print("MCP:", answer)


if __name__ == "__main__":
    asyncio.run(main())
