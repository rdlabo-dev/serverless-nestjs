# Developer guide

Use the lookup behind your booking screen to answer “A table for four tonight?”

- [JavaScript and TypeScript](typescript/README.md) · Ask “For six?” in the same thread or share the lookup with an MCP client.
- [Python](python/README.md) · Give the agent a typed function and ask it to check availability.

## When the guest wants a change

A quote leaves the booking untouched. A draft lets the guest edit the form.
A confirmed change must still pass your service’s permission and version checks.

See the [shared tool contract](tool-contract.md) for what each SDK supports
and [how a turn works](architecture.md) for the decisions behind a reply.

## Compatibility before 1.0

Check [TypeScript package compatibility](typescript/api.md#compatibility-before-10)
or [Python wheel requirements](python/README.md#choose-an-installation) before upgrading.
