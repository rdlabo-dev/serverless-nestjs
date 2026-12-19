from typing import TypedDict

from agent_inside import ToolKind, tool

RED_STOCK = 12


class Stock(TypedDict):
    count: int


def stock(sku: str) -> Stock:
    """Check stock"""
    return {"count": RED_STOCK if sku == "red" else 0}


def quote(sku: str):
    before = stock(sku)["count"]
    if not before:
        raise ValueError("Out of stock")
    return {
        "revision": "1",
        "summary": f"Reserve one {sku} bottle?",
        "changes": {"available": {"before": before, "after": before - 1}},
    }


@tool(kind=ToolKind.ACTION, preview=quote)
def reserve(sku: str, *, expected_version):
    """Reserve a bottle"""
    raise RuntimeError("This walkthrough never writes")


tools = [stock, reserve]
