"""Drive the same offline decisions with local Python tools."""
import asyncio
import json
import sys

from turn_probe import Turn


async def replay(case):
    calls, reviewed, generations, evidence = [], [], [], []

    async def stock(sku: str) -> int:
        calls.append("stock:" + sku)
        return 12 if sku == "red" else 4

    async def reserve(sku: str) -> str:
        calls.append("reserve:" + sku)
        return f"Reserved {sku}."

    tools = {"stock": stock, "reserve": reserve}
    turn = Turn(case.get("maxSteps", 5), "stock", "reserve")
    response = None
    while True:
        request = json.loads(turn.step(json.dumps(response)))
        if "generate" in request:
            data = request["generate"]
            generations.append(data["promoted"])
            if data["evidence"]:
                evidence.append(data["evidence"])
            response = case["steps"][len(generations) - 1]
        elif "review" in request:
            p = request["review"]
            reviewed.append(p["text"] if "text" in p else p["name"] + ":" + p["args"]["sku"])
            response = case["reviews"][len(reviewed) - 1][1]
        elif "execute" in request:
            response = await asyncio.gather(*(
                tools[call["name"]](**call["args"]) for call in request["execute"]
            ))
        else:
            return dict(calls=calls, reviewed=reviewed, generations=generations,
                        evidence=evidence, outcome=request)


async def main():
    print(json.dumps([await replay(case) for case in json.load(sys.stdin)]))


asyncio.run(main())
