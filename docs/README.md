# Developer guide

Use the lookup behind your booking screen to answer “A table for four tonight?”

- [JavaScript and TypeScript](typescript/README.md) · Ask “For six?” in the same thread or share the lookup with an MCP client.
- [Python](python/README.md) · Pass the previous exchange for “For six?” or [serve the lookup over MCP](python/mcp.md).

## When the guest wants a change

A quote leaves the booking untouched. A draft lets the guest edit the form.
A confirmed change must still pass your service’s permission and version checks.

Compare [SDK differences](sdk-differences.md), then explore the
[shared tool contract](tool-contract.md) and [how a turn works](architecture.md).
