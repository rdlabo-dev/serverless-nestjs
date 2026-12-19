from typing import TypedDict

from agent_inside import ToolKind, tool


class Stock(TypedDict):
    count: int


def stock(sku: str) -> Stock:
    """Check stock"""
    return {"count": 12 if sku == "red" else 0}


@tool(kind=ToolKind.ACTION)
def reserve(sku: str):
    """Reserve a bottle"""
    raise RuntimeError("This walkthrough never writes")


tools = [stock, reserve]
