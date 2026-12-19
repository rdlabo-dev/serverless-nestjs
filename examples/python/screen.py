"""Offline inventory screen over JSON and SSE. No socket, credentials or model calls."""

import asyncio
import json
from typing import TypedDict

import httpx2
from agent_inside import Agent, ToolKind, tool
from starlette.applications import Starlette
from starlette.responses import JSONResponse
from starlette.routing import Route


class Card(TypedDict):
    sku: str
    available: int


def stock(sku: str, *, context) -> Card:
    """Look up availability in the signed-in shop."""
    return {"sku": sku, "available": context[sku]}


class OfflineModel:
    def generate(self, question, *, history, **options):
        if question == "Draft a change":
            return {"calls": [{"name": "edit", "args": {"count": 3}}]}
        if not history:
            return {"calls": [{"name": "stock", "args": {"sku": "red"}}]}
        return {"text": json.dumps(history[-1]["results"][0])}

    def review(self, *args, **options):
        return "accept"


@tool(kind=ToolKind.PROPOSAL)
def edit(count: int):
    """Propose an inventory count."""


agent = Agent(OfflineModel(), tools=[stock, edit])


async def chat(request):
    # Fixture only. Real middleware resolves the shop from verified identity.
    shop = {"staff": {"red": 12}}.get(request.headers.get("authorization"))
    if shop is None:
        return JSONResponse({}, status_code=403)
    return await agent.handle(
        request,
        context=shop,
        output=Card,
        serialize_proposal=lambda draft: draft["args"],
        serialize=lambda card: {"card": card},
    )


async def main():
    app = Starlette(routes=[Route("/chat", chat, methods=["POST"])])
    async with httpx2.AsyncClient(transport=httpx2.ASGITransport(app=app), base_url="https://test") as client:
        body = {"message": "How many red bottles?"}
        assert (await client.post("/chat", json=body)).status_code == 403
        client.headers["authorization"] = "staff"
        assert (await client.post("/chat", json={**body, "context": {}})).status_code == 400
        result = (await client.post("/chat", json=body)).json()
        streamed = await client.post("/chat", json=body, headers={"accept": "text/event-stream"})
        events = [json.loads(line[6:]) for line in streamed.text.splitlines() if line.startswith("data: ")]
        assert all("card" not in event for event in events[:-1])
        assert events[-1]["card"] == result["card"] == {"sku": "red", "available": 12}
        print("JSON and SSE:", result["card"])
        draft = {"message": "Draft a change"}
        for accept in ("application/json", "text/event-stream"):
            response = await client.post("/chat", json=draft, headers={"accept": accept})
            data = (
                response.json()
                if accept == "application/json"
                else json.loads(response.text.strip().splitlines()[-1][6:])
            )
            assert data["proposal"] == {"count": 3} and "edit" not in response.text


if __name__ == "__main__":
    asyncio.run(main())
