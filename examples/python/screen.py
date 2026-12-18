"""Offline inventory screen over JSON and SSE. No socket, credentials or model calls."""
import asyncio
from contextlib import aclosing
import json
from typing import TypedDict

import httpx2
from starlette.applications import Starlette
from starlette.responses import JSONResponse, StreamingResponse
from starlette.routing import Route

from agent_inside import Agent


class Card(TypedDict):
    sku: str
    available: int


def stock(sku: str, *, context) -> Card:
    """Look up availability in the signed-in shop."""
    return {"sku": sku, "available": context[sku]}


class OfflineModel:
    def generate(self, question, *, history, **options):
        if not history:
            return {"calls": [{"name": "stock", "args": {"sku": "red"}}]}
        return {"text": json.dumps(history[-1]["results"][0])}

    def review(self, *args, **options):
        return "accept"


agent = Agent(OfflineModel(), tools=[stock])


async def chat(request):
    # Fixture only. Real middleware resolves the shop from verified identity.
    shop = {"staff": {"red": 12}}.get(request.headers.get("authorization"))
    if shop is None:
        return JSONResponse({}, status_code=403)
    try:
        body = await request.json()
    except ValueError:
        return JSONResponse({}, status_code=400)
    if (not isinstance(body, dict) or set(body) != {"message"} or
            not isinstance(body["message"], str) or not body["message"].strip()):
        return JSONResponse({}, status_code=400)
    question = body["message"]
    if request.headers.get("accept") != "text/event-stream":
        result = await agent.run(question, context=shop, output=Card)
        return JSONResponse({"status": result.status, "card": result.output})

    async def events():
        async with aclosing(agent.stream(question, context=shop, output=Card)) as stream:
            async for event in stream:
                payload = {"type": event["type"]}
                if "result" in event:
                    result = event["result"]
                    payload.update(status=result.status, card=result.output)
                yield f"data: {json.dumps(payload)}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream")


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


if __name__ == "__main__":
    asyncio.run(main())
