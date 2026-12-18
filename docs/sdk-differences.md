# SDK differences

Both SDKs can check availability and require approval before
a write. Choose the binding that fits your application and its storage.

| Task | TypeScript | Python |
| --- | --- | --- |
| Share a lookup | Reuse a Core read | Reuse a typed read with the `mcp` extra. |
| Review related reads | Core can derive [field summaries](typescript/tools.md#reviewing-related-reads) from the offered reads | The built-in Chat Completions reviewer uses the same summaries from [typed functions](python/tools.md#validate-a-read-result). |
| Limit access | Use catalog permissions or host-selected tools and check the target | Use `authorized_tools` or select reads in the host. Bind services to the caller |
| Write over MCP | Consume host approval for protected actions | Keep writes in the app. The MCP adapter serves reads only. |
| Explore a change | Grant a catalog preview or register `previewOf(action)` | Expose an authorized, side-effect-free lookup explicitly. Journal previews support approval. |
| Approve and recover | Use versioned execution, a locked store and business receipts | Use `contract_version`, a stable operation ID and the original journal |
| Continue a conversation | Use a thread | Pass prior turns |

Keep outstanding operations with their original binding and storage.
Neither binding supplies a transaction across the host database and
an external service.

Both SDKs exercise the [shared tool contract](tool-contract.md) with the same
[approval fixtures](../test/fixtures/tool-contract/approval.v1.json).
See the [TypeScript](typescript/confirmation.md) and [Python](python/confirmation.md)
guides for the storage each SDK expects.
