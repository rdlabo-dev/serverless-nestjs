# SDK differences

Both SDKs can [check availability](README.md) and require approval before
a write. Choose the binding that fits your application and its storage.

| Task | TypeScript | Python |
| --- | --- | --- |
| Share a lookup | Register a Core read for chat and MCP | Pass a typed function in `tools`. The wheel does not serve MCP. |
| Limit access | Use catalog permissions or host-selected tools and check the target | Register only authorized functions and bind services to the caller |
| Explore a change | Grant a catalog preview or register `previewOf(action)` | Expose an authorized, side-effect-free lookup explicitly. Journal previews support approval. |
| Approve and recover | Use versioned execution, a locked store and business receipts | Use `contract_version`, a stable operation ID and the original journal |
| Continue a conversation | [Use a thread](typescript/conversations.md) | [Pass prior turns](python/conversations.md) |

Keep outstanding operations with their original binding and storage.
Neither binding supplies a transaction across the host database and
an external service.

Both SDKs exercise the [shared tool contract](tool-contract.md) with the same
[approval fixtures](../test/fixtures/tool-contract/approval.v1.json).
See the [TypeScript](typescript/confirmation.md) and [Python](python/confirmation.md)
guides for the storage each SDK expects.
