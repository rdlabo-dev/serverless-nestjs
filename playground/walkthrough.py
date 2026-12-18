from typing import TypedDict

from agent_inside import action


class Stock(TypedDict):
    count: int


def stock(sku: str) -> Stock:
    """Check stock"""
    return {"count": 12 if sku == "red" else 0}


@action()
def reserve(sku: str):
    """Reserve a bottle"""
    raise RuntimeError("This walkthrough never writes")


tools = [stock, reserve]
