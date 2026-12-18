"""Share a read between chat and an in-process MCP client. No API key or network."""
import asyncio

import httpx2
from mcp import Client, types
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


# Public information for this demo. For private data, authorize both list
# and direct requests against ctx.request's verified principal.
async def resources(ctx, params):
    return types.ListResourcesResult(resources=[types.Resource(uri="venue://hours", name="Hours")])


async def hours(ctx, params):
    if str(params.uri) != "venue://hours":
        raise ValueError("Unknown resource")
    return types.ReadResourceResult(contents=[types.TextResourceContents(uri=params.uri, text="6–10 pm")])


async def prompts(ctx, params):
    return types.ListPromptsResult(prompts=[types.Prompt(name="availability")])


async def availability(ctx, params):
    if params.name != "availability":
        raise ValueError("Unknown prompt")
    message = types.PromptMessage(role="user", content=types.TextContent(type="text", text="A table for four tonight?"))
    return types.GetPromptResult(messages=[message])


async def main():
    agent = Agent(OfflineModel(), tools=tools_for(["tables.read"]))
    result = await agent.run("A table for four tonight?")
    assert result.finish_reason == "completed"
    print("Chat:", result.text)

    # A single public venue. Private services must use verified request identity.
    app = create_mcp_server("restaurant", tools=lambda request: tools_for(["tables.read"]),
                            allowed_hosts=["demo.test"], title="Restaurant",
                            on_list_resources=resources, on_read_resource=hours,
                            on_list_prompts=prompts, on_get_prompt=availability)
    async with app.router.lifespan_context(app):
        async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app)) as http:
            async with Client(streamable_http_client("https://demo.test/mcp", http_client=http)) as client:
                resource, = (await client.list_resources()).resources
                prompt, = (await client.list_prompts()).prompts
                print((await client.read_resource(resource.uri)).contents[0].text)
                print((await client.get_prompt(prompt.name)).messages[0].content.text)
                reply = await client.call_tool("tables", {"guests": 4})
                assert not reply.is_error and reply.structured_content == ["7 pm", "8 pm"]
                answer = " or ".join(reply.structured_content)
                assert answer == result.text
                print("MCP:", answer)


if __name__ == "__main__":
    asyncio.run(main())
