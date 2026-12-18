from typing import TypedDict

from agent_inside import authorized_tools


class Stock(TypedDict):
    sku: str
    count: int


class Shortage(TypedDict):
    sku: str
    missing: int


def stock(sku: str) -> Stock:
    """Read the current bottle count for a SKU"""
    return {"sku": sku, "count": {"red": 12, "blue": 8}.get(sku, 0)}


def shortage(sku: str) -> Shortage:
    """How many more bottles are needed to reach 20?"""
    return {"sku": sku, "missing": max(0, 20 - stock(sku)["count"])}


# Local staff fixture. Resolve both grants from the request in an app.
permission = ["inventory.read"]
tools = authorized_tools(
    {stock: permission, shortage: permission},
    current=permission,
    scopes=permission,
)
