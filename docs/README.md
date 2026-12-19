# Developer guide

Use the lookup behind your booking screen to answer “A table for four tonight?”

Choose [TypeScript](typescript/README.md) or [Python](python/README.md).
Ask “For six?” in the same conversation, then share the lookup with
an external assistant over MCP.

For a PHP application, [try the PHP binding](php/README.md) with Laravel and SQLite.

## When the guest wants a change

A quote leaves the booking untouched. A draft lets the guest edit the form.
A confirmed change must still pass your service’s permission and version checks.

Compare [SDK differences](sdk-differences.md), then explore the
[shared tool contract](tool-contract.md) and [how a turn works](architecture.md).
