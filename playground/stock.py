from typing import TypedDict


class Stock(TypedDict):
    count: int


inventory = {"red": 12, "blue": 8}


def stock(sku: str) -> Stock:
    """Check wine inventory by SKU"""
    return {"count": inventory.get(sku, 0)}


tools = [stock]
