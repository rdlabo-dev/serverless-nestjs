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
| Continue a conversation | Use a thread | [Start or resume a thread](python/conversations.md) from a snapshot or a scoped store. |
| Render an answer | Pass an output schema | Pass a [return type](python/api.md#structured-answers) and use `result.output`. |
| Restrict results | `toModelOutput`, `paginate` | [Select fields and page](python/tools.md#select-public-fields) with `@read`. |
| Draft an edit | `ToolKind.Proposal` | [Register proposals](python/tools.md#draft-a-change). |
| Cancel a pending change | Refuse an interrupt | [Cancel the exact pending record](python/confirmation.md#cancel-before-dispatch). |
| Serve a screen | Fetch request and response | [Starlette JSON or SSE](python/api.md#agenthandle). |
| Extend MCP | Server options and catalog | [Official SDK handlers](python/mcp.md#resources-and-prompts). |

TypeScript uses Standard Schema and supports application-specific request
preparation. Python accepts [supported annotations](python/tools.md#define-inputs)
and leaves custom HTTP parsing to the framework. Python read recovery
restarts the question and may repeat reads and inference. Write recovery
uses the business journal. Thread stores and cursors are binding-specific.

Keep outstanding operations with their original binding and storage.
Neither binding supplies a transaction across the host database and
an external service.

Both SDKs exercise the [shared tool contract](tool-contract.md) with the same
[approval fixtures](../test/fixtures/tool-contract/approval.v1.json).
See the [TypeScript](typescript/confirmation.md) and [Python](python/confirmation.md)
guides for the storage each SDK expects.
