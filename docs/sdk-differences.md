# SDK differences

The [experimental PHP SDK](php/README.md) covers synchronous lookups and versioned actions through FFI. The table below compares the two full SDKs.

The [TypeScript API](typescript/reference.md) defines the shared agent and
thread operations. The [Python API](python/reference.md) uses `Agent(...)` for
`createAgent(...)` and snake case for methods such as `run_streamed`.
API generation checks both method sets, `tool` and `ToolKind`.

Both SDKs can check availability and require approval before
a write. Choose the binding that fits your application and its storage.

| Task                    | TypeScript                                                                                            | Python                                                                                                                         |
| ----------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| Share a lookup          | Reuse a Core read                                                                                     | Reuse a typed read with the `mcp` extra.                                                                                       |
| Review related reads    | Core can derive [field summaries](typescript/tools.md#reviewing-related-reads) from the offered reads | The built-in Chat Completions reviewer uses the same summaries from [typed functions](python/tools.md#validate-a-read-result). |
| Resolve relative dates | Pass the venue’s business date in [run instructions](typescript/tools.md#dates-in-portable-tools). | Pass the same facts in [run instructions](python/tools.md#dates-in-portable-tools). |
| Limit access            | Set `enabled` on the tool using trusted context.                                                      | Set `enabled` on the tool using trusted context.                                                                               |
| Write over MCP          | Consume host approval for protected actions                                                           | Expose [versioned actions](python/mcp.md#offer-a-change) with a host operation and journal.                                    |
| Explore a change | Supply `preview` alone for chat. Register independent estimates as reads. | Supply [`preview`](python/tools.md#preview-a-change) for chat. Register independent estimates as reads. |
| Approve and recover     | Use versioned execution, a locked store and business receipts                                         | Use `contract_version`, a stable operation ID and the original journal                                                         |
| Continue a conversation | Use a thread                                                                                          | [Start or resume a thread](python/conversations.md) by ID in a scoped store.                                                   |
| Render an answer        | Pass an output schema                                                                                 | Pass a [return type](python/api.md#structured-answers) and use `result.output`.                                                |
| Restrict results        | `toModelOutput`, `paginate`                                                                           | [Select fields and page](python/tools.md#select-public-fields) with `@tool(kind=ToolKind.READ)`.                               |
| Draft an edit           | `ToolKind.Proposal`                                                                                   | [Register proposals](python/tools.md#draft-a-change).                                                                          |
| Cancel a pending change | Refuse an interrupt                                                                                   | [Decline the interrupt](python/conversations.md#resume-an-action) with `approved=False`.                                       |
| Serve a screen          | Fetch request and response                                                                            | [Starlette JSON or SSE](python/api.md#agenthandle).                                                                            |
| Extend MCP              | Server options and catalog                                                                            | [Official SDK handlers](python/mcp.md#resources-and-prompts).                                                                  |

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
