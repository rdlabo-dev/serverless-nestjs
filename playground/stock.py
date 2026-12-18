from typing import Literal

inventory = {"red": 12, "white": 3, "rose": 0}


def stock(sku: Literal["red", "white", "rose"]) -> dict[str, int]:
    """Check wine inventory by SKU"""
    return {"count": inventory[sku]}


tools = [stock]
