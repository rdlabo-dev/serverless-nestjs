# SDK differences

Both SDKs can check availability and require approval before
a write. Choose the binding that fits your application and its storage.

| Task | TypeScript | Python |
| --- | --- | --- |
| Share a lookup | Reuse a Core read | Reuse a typed read with the `mcp` extra. |
| Review related reads | Core can derive [field summaries](typescript/tools.md#reviewing-related-reads) from the offered reads | The built-in Chat Completions reviewer uses the same summaries from [typed functions](python/tools.md#validate-a-read-result). |
| Limit access | Use catalog permissions or host-selected tools and check the target | Use `enabled` and request context, or select functions with `authorized_tools`. |
| Write over MCP | Consume host approval for protected actions | Expose [versioned actions](python/mcp.md#offer-a-change) with a host operation and journal. |
| Explore a change | Grant a catalog preview or register `previewOf(action)` | Expose [a derived preview](python/tools.md#preview-a-change) with an independent authorization check. |
| Approve and recover | Use versioned execution, a locked store and business receipts | Use `contract_version`, a stable operation ID and the original journal |
| Continue a conversation | Use a thread | [Start or resume a thread](python/conversations.md) from a trusted snapshot. |
| Render an answer | Pass an output schema | Pass a [return type](python/api.md#structured-answers) and use `result.output`. |

Keep outstanding operations with their original binding and storage.
Neither binding supplies a transaction across the host database and
an external service.

Both SDKs exercise the [shared tool contract](tool-contract.md) with the same
[approval fixtures](../test/fixtures/tool-contract/approval.v1.json).
See the [TypeScript](typescript/confirmation.md) and [Python](python/confirmation.md)
guides for the storage each SDK expects.
