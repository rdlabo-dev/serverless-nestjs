"""Optional Starlette response adapter. The host supplies all trusted options."""

import json
from contextlib import aclosing


async def handle(self, request, *, output=None, serialize=None, serialize_proposal=None, **options):
    """Handle a Starlette POST containing a message and return JSON or a server-sent event stream."""
    from starlette.responses import JSONResponse, StreamingResponse

    headers = {"Cache-Control": "no-store"}
    if request.method != "POST":
        return JSONResponse({}, status_code=405, headers={**headers, "Allow": "POST"})
    if output is not None and not callable(serialize):
        raise TypeError("Select the public fields of a structured response with serialize")
    if request.headers.get("content-type", "").partition(";")[0].strip().lower() != "application/json":
        return JSONResponse({}, status_code=415, headers=headers)
    raw = bytearray()
    async for part in request.stream():
        if len(raw) + len(part) > 1024 * 1024:
            return JSONResponse({}, status_code=413, headers=headers)
        raw.extend(part)
    try:
        body = json.loads(raw)
    except (ValueError, RecursionError):
        return JSONResponse({}, status_code=400, headers=headers)
    if (
        not isinstance(body, dict)
        or set(body) != {"message"}
        or not isinstance(body["message"], str)
        or not body["message"].strip()
    ):
        return JSONResponse({}, status_code=400, headers=headers)

    def public(result):
        data = {"status": result.status}
        if result.status == "completed":
            if output is None:
                data["text"] = result.text
            elif result.output is not None:
                data.update(serialize(result.output))
        else:
            data["finishReason"] = result.finish_reason
            if result.proposal is not None and serialize_proposal is not None:
                data["proposal"] = serialize_proposal(result.proposal)
        return data

    question = body["message"]
    if "text/event-stream" not in request.headers.get("accept", "").lower():
        return JSONResponse(public(await self.run(question, output=output, **options)), headers=headers)

    async def events():
        async with aclosing(self.run_streamed(question, output=output, **options)) as stream:
            async for event in stream:
                payload = {"type": event["type"]}
                if "result" in event:
                    payload.update(public(event["result"]))
                yield f"data: {json.dumps(payload, allow_nan=False)}\n\n"

    return StreamingResponse(events(), media_type="text/event-stream", headers=headers)
