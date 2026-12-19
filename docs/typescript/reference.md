# TypeScript API index

Generated from source comments by `npm run api:update`.

## @agent-inside/auth

### Values

- `createAuth` Creates a bearer authenticator with personal token management. Apply the returned scopes to the tool context before MCP dispatch. Creates a resource authenticator for OAuth or personal tokens. Apply the returned scopes to the tool context before MCP dispatch.
  - `metadata` Return the protected resource metadata response.
  - `authenticate` Resolve request credentials into access or an authentication challenge.
  - `issueToken` Handle a token issuance request.
- `defineRestrictions` A single contract for untrusted wire data, the consent UI and the resource server. Parsers must reject unknown fields and return null or throw for invalid inputs.
  - `decode` Parse a serialized selection and return null if it is invalid.
  - `encode` Serialize a selection and throw if the parser rejects the result.
  - `choices` Validate the choices offered for consent and return null on failure.
  - `policy` Adapt selection rules to a policy that accepts serialized restrictions.
  - `policy().choices` List the choices this caller may grant.
  - `policy().apply` Decode the selected restriction before narrowing access.
  - `policy().contains` Check whether a delegated restriction stays within its parent.

### Types

- `Access` Describes current access for a principal. Only scopes shared with the presented credential remain effective.
- `AuthOptions` Configures an HTTPS resource with a personal token store, an OAuth verifier, or both.
  - `authorize` Resolve current access for the principal or return null to deny it.
  - `activeScopes` Return null on revocation. Resolve against the issuer's current grant for this exact principal and client.
- `Delegation` Identifies the parent OAuth grant to recheck when a delegated token is used.
- `Identity` Captures the principal, scopes and credential version granted at consent or token issuance.
- `OAuthVerifier` Verifies OAuth bearer tokens for the requested resource and returns the identity recorded at consent.
  - `verify` Use the issuer SDK to validate signature, issuer, expiration and resource.
- `PersonalToken` Stored credential metadata, including the owning resource and any parent OAuth grant.
- `Policy` Resolves current access for a verified principal. Return null from `authorize` when access has been revoked.
  - `authorize` Resolve current access for the principal or return null to deny it.
- `Principal` Server-verified identity. Use null only for explicitly tenant-wide access.
- `ResourceAuth` Authenticates resource requests and exposes handlers for OAuth metadata and delegated token issuance.
  - `metadata` Return the protected resource metadata response.
  - `authenticate` Resolve request credentials into access or an authentication challenge.
  - `issueToken` Handle a token issuance request.
- `Restrictions` Narrows the tool context to a selected restriction. Return null from `apply` to deny access.
  - `apply` Narrow the context to the requested restriction or return null to deny it.
  - `contains` Required only to delegate a different restriction. Unknown subsets are refused.
- `TokenInput` Requests a personal token for one principal with a nonempty scope set that excludes token issuance.
- `TokenOptions` Configures personal token storage and optional checks against the current OAuth grant.
  - `activeScopes` Return null on revocation. Resolve against the issuer's current grant for this exact principal and client.
- `TokenStore` Persists personal tokens by digest and lists credentials for the specified principal.
  - `get` Look up a personal token by ID.
  - `put` Persist the personal token record.
  - `delete` Revoke a personal token by ID.
  - `list` List the personal tokens belonging to this principal.

## @agent-inside/auth/cloudflare

### Values

- `WorkspaceScope` Names the standard workspace scopes for reading, writing and issuing tokens.
- `createWorkersOAuthProvider` Creates a Workers OAuth provider that checks current access before forwarding requests to the host MCP handler.
- `createWorkersWorkspace` The host supplies a principal only on its own authenticated management route.
  - `fetch` Dispatch a request for the configured origin using the Worker’s KV namespace and execution context.
- `workersGrant` Builds matching grant metadata and protected properties for a single Workers OAuth consent.

### Types

- `PendingAction` Stores a proposed tool call and its approval state until consumption or expiry.
- `WorkersAuthOptions` Configures Workers OAuth with a host handler that maps effective scopes and identity into MCP tool context.
  - `authorize` Resolve the principal's access using the current Workers environment.
  - `storage` Select the token store for this environment.
  - `storage().get` Look up a personal token by ID.
  - `storage().put` Persist the personal token record.
  - `storage().delete` Revoke a personal token by ID.
  - `storage().list` List the personal tokens belonging to this principal.
- `WorkspaceOptions` Connects OAuth consent and management routes to the workspace store, membership checks and MCP handler.
  - `stepUp` Return the complete required scopes only for operations safe to disclose to this OAuth client.
  - `authorize` Resolve workspace access for the signed-in principal.
- `WorkspaceRecord` Represents a personal token, an action awaiting consumption or a temporary token issuance record.
- `WorkspaceStore` Live records only. Conditional writes and deletes must be atomic on the primary.
  - `get` Load a workspace record by key.
  - `list` Management may also display recently expired personal tokens.
  - `recordTokenUse` Record the last use of a token at the given time.
  - `insert` Insert if absent or expired.
  - `approve` Compare the current record id and state. A stale approval cannot consume a replacement.
  - `decline` Atomically delete only an unapproved action.
  - `remove` Remove a connection belonging to the specified owner.

## @agent-inside/auth/client

### Values

- `WorkspaceScope` Names the standard workspace scopes for reading, writing and issuing tokens.
- `createWorkspaceClient` One active login per client. Reopening invalidates all pending work and previous UI handles.
- `defineRestrictions` A single contract for untrusted wire data, the consent UI and the resource server. Parsers must reject unknown fields and return null or throw for invalid inputs.
  - `decode` Parse a serialized selection and return null if it is invalid.
  - `encode` Serialize a selection and throw if the parser rejects the result.
  - `choices` Validate the choices offered for consent and return null on failure.
  - `policy` Adapt selection rules to a policy that accepts serialized restrictions.
  - `policy().choices` List the choices this caller may grant.
  - `policy().apply` Decode the selected restriction before narrowing access.
  - `policy().contains` Check whether a delegated restriction stays within its parent.
- `workspacePolicy` Provides workspace defaults. Use the current connection settings to determine which token lifetimes are available.
- `workspaceRoutes` Returns the OAuth, discovery and token issuance paths for a workspace resource URL.

### Types

- `TokenForm` Describes the label, lifetime and access requested for a new workspace token.
- `TokenIssueState` Tracks a single issuance dialog. An uncertain result means the request may have succeeded without returning a secret.
- `TokenIssuer` Issues and copies a personal token within the current dialog. Keep the dialog open until the user has saved the secret.
  - `subscribe` Scoped to this dialog. Receives null when the session or dialog closes.
  - `issue` Create a personal token from the submitted form.
  - `copy` Copy the newly issued token to the clipboard.
  - `canDismiss` Check whether the token dialog can be dismissed.
- `TokenLifetime` Durations in days. Half a day represents twelve hours.
- `TokenOptions` Lists the defaults, lifetime choices and limits for the current user’s token form.
- `WorkspaceApproval` Shows the requesting client, tool input and expiry for an action awaiting the user’s decision.
- `WorkspaceClient` Manages consent, connections and pending actions for one active workspace session.
  - `open` Open the workspace with an optional authorization fragment.
  - `close` Close the workspace and stop watching the session.
  - `refresh` Reload the current workspace.
  - `decide` Accept or reject the authorization request and return the redirect when available.
  - `copyUrl` Copy the connection URL.
  - `withIssuer` Present the token issuer for the lifetime of the callback.
  - `revoke` Revoke the selected connection.
  - `approve` Approve the pending request.
  - `decline` Decline the pending request.
- `WorkspaceClientOptions` Connects the workspace UI to the host’s login session, authenticated requests and state updates.
  - `authenticate` Return the signed-in user or null when signed out.
  - `headers` Build request headers for this user.
  - `isCurrent` Check that the user still owns the active session.
  - `watch` Invalidate immediately on logout or account replacement.
  - `account` Provide a display label for the signed-in account.
  - `onChange` Render the latest workspace state.
  - `onClose` Notify the host when the workspace closes.
  - `writeClipboard` Copy a value using the host's clipboard.
  - `fetch` Supply a custom fetch implementation for workspace requests.
- `WorkspaceConnection` Describes an OAuth grant or personal token that the user can inspect or revoke.
- `WorkspaceConnections` Combines the MCP endpoint, linked clients, pending approvals and token settings for the current account.
- `WorkspaceConsent` Identifies the OAuth client, redirect destination and requested access to display before consent.
- `WorkspaceState` Provides the current workspace view for rendering. Token secrets are confined to the issuance dialog.

## @agent-inside/auth/workspace

### Values

- `WorkspaceScope` Names the standard workspace scopes for reading, writing and issuing tokens.
- `createWorkspaceHandler` Bind static routes once. The Cloudflare provider and authorized services are request-local.
  - `handle` Serve a workspace request with request-local services. Management requests require a principal.

### Types

- `WorkspaceRecord` Represents a personal token, an action awaiting consumption or a temporary token issuance record.

## @agent-inside/auth/mysql

### Values

- `createMysqlWorkspaceStore` MySQL 8 workspace records. Both record_key and id must be unique.
  - `get` Load a workspace record by key.
  - `list` Management may also display recently expired personal tokens.
  - `recordTokenUse` Record the last use of a token at the given time.
  - `insert` Insert if absent or expired.
  - `approve` Compare the current record id and state. A stale approval cannot consume a replacement.
  - `decline` Atomically delete only an unapproved action.
  - `remove` Remove a connection belonging to the specified owner.

### Types

- `MysqlWorkspaceOptions` Pass a parameterizing SQL tag, a trusted table identifier and a primary connection. Execute returns the mysql2 result tuple.
  - `sql` Build a parameterized query from a tagged template.
  - `execute` Run a statement on the primary connection and return the mysql2 result tuple.
  - `transaction` Execute the callback in a database transaction.

## @agent-inside/core

### Values

- `AgentErrorCode` Stable machine-readable codes for assistant failures; clients translate these, not messages.
- `FinishReason` How a run ended. Check for interruption before treating the reply as complete.
- `ToolKind` Identifies a read, an action that can change application state, or a proposal for the host to handle.
- `agentError` Create a JSON error response with the HTTP status for the code and an optional public message.
- `createAgent` Connect a model to optional tools once, then reuse the agent with each caller's context.
- `createBudget` Reserve and settle multiple spending limits together. Supply a shared store to coordinate workers.
  - `reserve` Reserve capacity under all applicable limits before starting a turn.
  - `reserve().admitTool` Consume one dispatch from each matching tool allowance if all permit it.
  - `reserve().settle` Settle reserved capacity against recorded usage once.
  - `reserve().release` Return an unused reservation without charging it.
- `errorMessage` Return the default display message for an agent error code.
- `memoryBudgetStore` Create an in-memory account store for runs sharing this instance in one process.
- `memoryThreadStore` Keep up to 100 conversations by default, evicting the least recently saved when full.
- `messageHistory` Request-local adapter for one authorized, chronological host transcript. The host persists the new pair.
  - `checkpoint` Return the newly accepted checkpoint with its original reply ID, if one was saved.
- `monthlyBudget` A budget reserving against a UTC-monthly account; pair with a shared `BudgetStore` across workers.
  - `snapshot` Read a copy of the current monthly account.
  - `reserve` Hold capacity before generation or return a refusal.
  - `reserve().settle` Apply actual usage to the hold once, sharing the result across retries.
- `readAgentRequest` Parse a JSON or multipart message and untrusted context. Authenticate and limit body size first.
- `reservedTokens` Reserve a fixed turn ceiling or estimate a hold from the output allowance.
  - `reserve` Hold capacity before generation or return a refusal.
  - `reserve().settle` Apply actual usage to the hold once, sharing the result across retries.
- `scopeGrant` Intersect current access with credential scopes and check requested grants and delegation limits.
- `summarizeRun` Server-side reporting only. External calls do not change the turn or settle a budget.
- `tokenIssueScope` Scope required to issue a personal token through delegation.
- `tool` Declare a portable read, proposal or confirmed action. The map key supplies its name.

### Types

- `ActionContext` Tool context with the business idempotency key and expected revision when available.
  - `progress` Optional screen progress channel. Use only display-safe stage and detail values.
- `Agent` Run individual turns, handle HTTP requests or continue a conversation through a thread.
  - `run` Run a turn with an output schema. Read output only when finishReason is completed. Run one turn and inspect finishReason before displaying the reply or requesting approval.
  - `run().toResponse` Convert the turn result to an HTTP response. Project structured output before returning it in an HTTP response.
  - `runStreamed` Start a turn and follow progress while waiting for the validated output or a stop reason. Start a turn immediately and return controls for progress, corrections and cancellation.
  - `handle` Handle a POST request and return JSON or a stream of server-sent events based on the Accept header.
  - `startThread` Create a handle for a new conversation and reuse it for subsequent turns.
  - `resumeThread` Open an existing conversation by ID under the same owner scope used to start it.
- `AgentEvent` A sequenced observation delivered to the host's onEvent callback during a run.
- `AgentInput` A user message supplied as plain text or an ordered sequence of text and media parts.
- `AgentOf` Agent with the context requirements and thread capabilities inferred from its tool definitions.
  - `run` Run a turn with an output schema. Read output only when finishReason is completed. Run one turn and inspect finishReason before displaying the reply or requesting approval.
  - `run().toResponse` Convert the turn result to an HTTP response. Project structured output before returning it in an HTTP response.
  - `runStreamed` Start a turn and follow progress while waiting for the validated output or a stop reason. Start a turn immediately and return controls for progress, corrections and cancellation.
  - `handle` Handle a POST request and return JSON or a stream of server-sent events based on the Accept header.
  - `startThread` Create a handle for a new conversation and reuse it for subsequent turns.
  - `resumeThread` Open an existing conversation by ID under the same owner scope used to start it.
  - `threads` Attach a conversation store and require an owner scope for each thread. Use a store with exclusive locking to support action approvals or checkpoint recovery.
- `AgentOptions` Model and named tools shared across runs. Supply the caller's context and limits at run time.
- `AgentResponse` Successful JSON body or terminal SSE reply, before client validation.
- `AgentStorage` Conversation storage and optional attachment storage for an agent's threads.
- `ApprovalRequirement` Whether the host must obtain confirmation before executing this action.
- `ArtifactStore` Store an ordered request separately from thread history. Expire it by expiresAt.
  - `put` Store the input parts for later retrieval.
  - `get` Retrieve the stored input parts if available.
- `Budget` Token limit, settled usage and remaining balance for the account.
- `BudgetLimit` A daily, monthly or lifetime ceiling on tokens, cost or tool dispatches, with a reservation per run.
- `BudgetOptions` Set a fixed or monthly token allowance and optionally share it across runs by account ID.
  - `now` Clock used for reservation timestamps and UTC billing periods.
- `BudgetPolicyStore` Serialize transactions per account and commit the returned snapshot atomically.
  - `update` Atomically update the budget snapshot for this scope.
- `BudgetStore` Apply each update atomically to one account and commit the callback's changes before returning.
  - `update` Apply a change atomically to the monthly account and return its result.
- `CalendarOptions` Business date, time zone and start of week used to resolve relative calendar requests.
- `ExecutionConfig` Configure versioned action approvals and optional recovery checkpoints on a locked thread store.
  - `reviewPreview` Optional host model review. Continuing never satisfies human approval.
- `InputPart` A text segment or an image, audio clip or file with its media type and bytes.
- `Interrupt` Display this preview to the user and return its interruptId with their decision before it expires.
- `InterruptDecision` The user's approval or refusal for the exact interrupt shown to them.
- `InvocationLimits` Ceilings for a single run. An in-flight call can cross the admission threshold.
- `PortableAction` An action registered with tool() that retains its input schema and required application context.
- `PortableRead` A read registered with tool() that retains its input schema, result type and required context.
- `PortableTools` A map of reusable tool definitions whose handlers may require different application services.
- `Provider` A provider that also ships default model ids per tier.
  - `jev` Classify requests and review proposed responses.
  - `transport` Send a structured query to the selected model and return its response and usage.
- `Rates` USD prices per million tokens by model. Optional success rates affect selection only.
- `ResponseMetadata` Public thread and usage information returned alongside a reply, with optional balance and checkpoint.
- `RunBudget` Token allowance or reservation policy applied before the run starts inference.
  - `now` Clock used for reservation timestamps and UTC billing periods.
  - `reserve` Atomically reserve tokens; resolve `reply` to reject before inference.
  - `reserve().settle` Commit actual usage and recover the unused reservation.
- `RunEvent` A streamed progress update or the final run.completed event carrying the result.
- `RunOptions` Host settings for one text response, including caller context, thread selection and spending limits.
  - `onEvent` Observe events from this turn as they occur.
- `RunResult` Inspect finishReason to distinguish a completed reply, a pending decision or a stopped run.
  - `toResponse` Convert the turn result to an HTTP response. Project structured output before returning it in an HTTP response.
- `ScopedAgent` A resumable operation must be bound to an owner on its first request.
  - `run` Run one turn and inspect finishReason before displaying the reply or requesting approval. Run a turn with an output schema. Read output only when finishReason is completed.
  - `run().toResponse` Convert the turn result to an HTTP response. Project structured output before returning it in an HTTP response.
  - `runStreamed` Start a turn immediately and return controls for progress, corrections and cancellation. Start a turn and follow progress while waiting for the validated output or a stop reason.
  - `handle` Handle a POST request and return JSON or a stream of server-sent events based on the Accept header.
  - `startThread` Create a handle for a new conversation and reuse it for subsequent turns.
  - `resumeThread` Open an existing conversation by ID under the same owner scope used to start it.
- `StreamedRun` A running turn with optional progress events, controls and an independently awaitable result.
  - `toResponse` Consume the events as an HTTP stream. For structured output, serialize only fields the client may see.
  - `steer` Queue a correction for this turn. Returns false if the run can no longer accept changes.
  - `cancel` Request cancellation of pending work. Completed writes remain in effect.
- `Thread` A conversation handle that keeps the same ID and owner scope across turns.
  - `run` Run one turn and inspect finishReason before displaying the reply or requesting approval. Run a turn with an output schema. Read output only when finishReason is completed.
  - `run().toResponse` Convert the turn result to an HTTP response. Project structured output before returning it in an HTTP response.
  - `runStreamed` Start a turn immediately and return controls for progress, corrections and cancellation. Start a turn and follow progress while waiting for the validated output or a stop reason.
  - `resume` With interrupts enabled, submit the user's decision for a pending action.
  - `recover` With checkpoints enabled, continue a run by ID or check the outcome of a claimed write.
  - `discard` With checkpoints enabled, discard a read checkpoint. Returns false if removal is unsafe.
- `ThreadOptions` Owner scope for starting or reopening a thread. Derive it from the authenticated caller.
- `ThreadRunOptions` Settings for one turn on a thread that already holds its ID and owner scope.
  - `onEvent` Observe events from this turn as they occur.
- `ThreadStore` Persist serialized conversations under the full opaque key. Durable execution also requires an exclusive lock.
  - `withLock` Hold a shared, exclusive lock for the entire read, execution and commit. Run work exactly once.
  - `load` Read the saved conversation snapshot if present.
  - `save` Persist the conversation snapshot under its scoped key.
- `ToolContext` Private application services, call ID and optional cancellation and progress channels for one invocation.
  - `progress` Optional screen progress channel. Use only display-safe stage and detail values.
- `ToolOperation` A reusable tool definition that receives its name from the key in the application's tool map.
- `ToolPreview` A read-only account of the effects the host can commit at this revision.
- `ToolServices` The combined application context required by every tool in a map.
- `Tools` A shared map of chat and MCP tools consuming one application context.
- `Usage` Calls and charges for the whole run, including review and retries. Incomplete totals are null.
- `UsageRecord` One metered quantity for a run, with its source, unit, reporting status and optional USD cost.
- `UsageStatus` Whether a usage figure was reported, estimated or unavailable.

## @agent-inside/core/provider

### Values

- `defineProvider` Connect a model service to the built-in reviewed tool loop.
- `openAICompatible` Direct Chat Completions connection with independent routing and review requests.

### Types

- `DecisionProvider` Classification and review decision callback for a provider.
- `DirectProvider` Bind a transport to the provider's configured model tiers.
- `ModelCapabilities` Tool support and output limits for a model.
- `ProviderOptions` Model identifiers, capabilities and callbacks for a direct provider.
  - `generate` Send a structured query to the selected model and return its response and usage.
  - `decide` Classify requests and review proposals. By default the agent uses the generation transport.
- `StructuredTransport` Send one model request and report its answer, tool calls or unavailability along with token usage.

## @agent-inside/core/client

### Values

- `AgentClientError` Report an unsuccessful agent request to the caller.
  - `static fromResponse` Build an error from an HTTP status and a parsed or raw response body.
- `agentAccept` Request an event stream with JSON as a fallback.
- `createAgentClient` Create an HTTP client for an agent endpoint.
- `createReplyDecoder` Decode streamed reply events incrementally.
  - `feed` Append the next chunk of a server-sent event stream.
  - `cumulative` Supply all response text received so far and decode only the new suffix.
  - `finish` Close the decoder and validate the final reply, optionally supplied as a JSON body.
- `isEventStream` Check whether a response carries server-sent events.

### Types

- `AgentClient` Send requests to an agent endpoint and receive its replies.
  - `send` Send one message and resolve the decoded reply.
- `AgentResponse` Successful JSON body or terminal SSE reply, before client validation.
- `ClientResult` Validated business data or a control message, never both.
- `ResponseMetadata` Public thread and usage information returned alongside a reply, with optional balance and checkpoint.

## @agent-inside/core/context/schema

### Values

- `storedCheckpoint` Trusted storage only. The host must match through to an authorized reply.

### Experimental values

- `choiceSelections` One-based selections refer to a previously shown list. The host supplies its grouping fields.
- `clarification` Distinguish a yes/no clarification from a reply that needs no confirmation.
- `memorySchemas` Build validators for conversation memory with application-defined ID and text limits.
- `readSelection` A fresh or amended lookup, a repeat, or a selection from one particular prior reply.
- `readTurn` Validate a nonnegative integer turn index.
- `screenStep` Validate a proposed screen operation against the visible controls.

## @agent-inside/core/context

### Values

- `createReplySession` One local writer per open transcript. The host's atomic claim arbitrates between devices. Discard the session when changing the authorized scope.
  - `close` Stop accepting claims and clear the active indicator without cancelling an answer in progress.
  - `run` Acquire the claim and answer once. Return true only if the answer completed with the session open.
- `createTranscriptArchive` One authorized history window. Replace it when the head or scope changes.
  - `status` Coverage of the authorized window. A failed page is retryable on the next extend.
  - `retryable` True only when the last page request failed and its cursor is still available.
  - `extend` Fetch at most two pages per turn. Failed loads leave the cursor retryable.
  - `history` Prepend loaded pages to the current rows and drop leading replies without a parent reference.
  - `canCompact` Check for uninterrupted coverage back to the checkpoint or the start of history.
- `openTranscript` Project completed exchanges from an authorized transcript into conversation memory.
- `textPage` Page a stable text source by UTF-16 offset. The budget includes JSON escaping and the cursor.
- `transcriptFormat` Define how transcript messages become model-visible observations.
  - `memory` Open conversation memory from authorized rows using dated question and reply pairs.
  - `restore` Rebuild history from relevant archived turns and recent exchanges, projecting only selected facts.
  - `pack` Fit history into a byte budget while keeping whole turns and their observations together.
  - `openTurn` Start a question on an authorized timeline, carrying forward only events from the same scope.
  - `openTurn().event` Record a configured event for the next request.
  - `openTurn().reply` Append an assistant message with optional projected facts and clear pending events.
  - `openTurn().request` Build a bounded request with the current history and available memory.
  - `openTurn().advance` Update the memory queue after checkpoint review when memory is enabled.
  - `request` Combine the request body, packed history and optional memory within the byte limit.
  - `dialogue` Render model messages with evidence selected by the caller for each reply.
  - `read` Inspect a packed request and return model history and subjects mentioned in the latest exchange.
  - `read().replyAt` Look up facts for a reply by message index, defaulting to the previous dialogue message.
  - `isEvent` Check for a configured event prefix.
  - `isUser` Recognize user input, including untagged text.
  - `isReply` Check for the assistant prefix.
  - `previous` Return the index of the penultimate dialogue message, skipping events, or -1 if absent.
  - `inspect` Separate events from dialogue and index reply observations by their original message positions.
  - `inspect().replyAt` Look up facts for a reply by message index, defaulting to the previous dialogue message.
  - `parse` Remove the role prefix and return the message role and content, skipping events.

### Types

- `Checkpoint` An accepted summary and the last turn it covers.
- `ReplyClaim` Identify the question and the reply being produced for it.
- `Transcript` Read conversation memory and advance its checkpoint.
  - `advance` Commit the accepted checkpoint and return the boundary to persist.
- `TranscriptMessage` A message in the application's transcript format.

### Experimental values

- `dialogueRows` Group replies with their questions in question order, even when replies arrive late.
- `fitMemory` Fit a batch and pending turns in the bytes left after memoryReserveBytes and the rest of the request.
- `fitPending` Fit pending turns within the remaining byte budget.
- `hasCheckpointBoundary` Check whether a transcript page includes the checkpoint and the complete exchange it covers.
- `matchChoices` Resolve exact labels in every requested group. Ambiguous labels require numbered choices.
- `memoryReserveBytes` Reserve the checkpoint and JSON framing for a memory field before allocating optional content.
- `packEntries` Encode entries as messages with observations indexed by turn.
- `packTurns` Retain whole turns and reindex observations within a serialized byte budget.
- `packWithMemory` Pack conversation history and memory into a bounded request.
- `planCompaction` Select older turns for summarization while preserving the recent window.
- `recallTurns` Select relevant turns from the history the caller may access.
- `renderDialogue` Render dialogue entries for the model.
- `resolveChoices` Resolve one-based positions against the original offers, never a fresh query. Reject the whole selection on missing or ambiguous groups. Unanswered groups stay in display order. The caller owns the scope and lifetime of the offers.
- `resumeMemory` Restore pending history when a summary cannot advance the checkpoint.
- `taggedDialogue` Interpret dialogue using application-defined message tags.
  - `isEvent` Check for a configured event prefix.
  - `isUser` Recognize user input, including untagged text.
  - `isReply` Check for the assistant prefix.
  - `previous` Return the index of the penultimate dialogue message, skipping events, or -1 if absent.
  - `inspect` Separate events from dialogue and index reply observations by their original message positions.
  - `inspect().replyAt` Look up facts for a reply by message index, defaulting to the previous dialogue message.
  - `parse` Remove the role prefix and return the message role and content, skipping events.
- `unpackTurns` Reattach observations to the messages in a packed request.
- `visibleTurnIds` Collect the source turn IDs represented in request observations.

### Experimental types

- `CompactionOptions` Start compaction when either threshold is reached outside the recent window.
- `ContextPolicy` Control which history entries to include and what the model can see.
  - `startsTurn` Whether `row` starts a new turn after `previous`.
  - `belongs` Whether an archived row belongs to the same subject turn as `root`.
  - `include` Whether a turn may be retrieved at all.
  - `project` Render a row for the prompt; archived rows may render differently.
  - `searchable` The text matched against the question — projected fields only, never private data.
  - `subjects` Subject labels boosting retrieval of related turns.
- `Entry` A message with optional context. The envelope reserves the turn index.
- `Memory` Compaction state carried with a turn: unsummarized dialogue plus the checkpoint.
- `PackedTurns` Retained messages and observations indexed relative to those messages.

## @agent-inside/core/cloudflare

### Values

- `workersJev` Jev decision function backed by the Workers AI gateway.
- `workersProvider` Structured provider (Jev + Responses transport) backed by Workers bindings.
- `workersResponsesRequest` Convert a generation request to the Workers AI Responses format.

### Types

- `JevBinding` Workers AI gateway operations required for Jev decisions.
  - `run` Run the selected model through the configured gateway.
  - `gateway` Access the named AI gateway.
  - `gateway().getLog` Look up the gateway request to recover its reported cost.
- `ResponsesBinding` Workers AI operations required to generate responses.
  - `run` Run the selected model through the configured gateway.
  - `gateway` Access the named AI gateway.
  - `gateway().getLog` Look up the gateway request to recover its reported cost.
- `WorkersProviderBinding` Workers AI binding supporting both decisions and generation.
  - `run` Run the selected model through the configured gateway.
  - `gateway` Access the named AI gateway.
  - `gateway().getLog` Look up the gateway request to recover its reported cost.
- `WorkersProviderOptions` Request overrides and the default generation output limit.
  - `settings` Resolve the request settings for a model.
- `WorkersRequestOptions` Model policy and deadline for a Workers AI request.
  - `settings` Resolve the request settings for a model.

## @agent-inside/core/structured

### Values

- `ReplyTool` Names of the built-in terminal replies: direct answer, question, blocker explanation.
- `createReservationStore` Expiry releases capacity. A receipt remains chargeable once until reconciled by the host.
  - `reserve` Hold tokens within this scope and period or report why the hold failed.
  - `settle` Reconcile the hold with actual usage and any new model statistics.
- `mergeOutcomes` Add a newly completed turn's statistics to an existing history.
- `modelHistory` Track generation costs and review verdicts by model and difficulty.
  - `record` Add generation costs and reviewer verdicts from a turn.
  - `snapshot` Return an independent copy of the model statistics.

### Types

- `Outcomes` Model statistics keyed by difficulty and model identifier.
- `TokenHold` A temporary reservation of token capacity, identified by its settlement ID and expiration time.
- `TokenReport` A run's total token count and the account balance after settlement.
- `ToolCall` A model's requested operation and arguments, optionally accompanied by a provider-side result or error.
- `ToolDeclaration` A tool's name, description and input schema for advertising it to a model without an execution handler.
- `ToolDefinition` A provider-independent tool schema with handlers to validate and execute a call.
  - `validate` Validate the proposed call and optionally report invalid fields.
  - `execute` Execute the validated call in the supplied context.

## @agent-inside/core/tools

### Values

- `approvedAction` A host consumes an exact, single-use approval and returns its business idempotency key.
  - `consume` Claim approval for this input and invocation exactly once.
  - `execute` Run only with the unchanged input and matching approval receipt.
- `bindTools` Bind named tools for direct invocation with argument validation, access checks and approval handling. Bind tools that share a known application context for direct invocation.
- `currentSelection` Expose just the display name selected by the host for this request.
- `formatDate` Format a civil date without converting it to the host's local time zone.
- `includesLocalTime` Inclusive HH:mm window. A decreasing pair crosses midnight.
- `nextCalendarDay` Return the calendar date after the supplied YYYY-MM-DD date.
- `pageCursor` Optional Zod input for the opaque cursor returned by pageToolResult.
- `pageToolResult` Call with a freshly authorized JSON result. A cursor identifies content, never access.
- `previewOf` Register this read only where the preview display is safe to disclose.
- `previousRead` Address one authorized observation. Never infer a substitute turn or publish the record by default.

### Types

- `ActionProjection` Select the fields of a private action result that may be shared with the model.

## @agent-inside/core/ai-sdk

### Values

- `aiSdk` Connect a single model, a tier map with its classifier, or a provider resolving model ids.
- `aiSdkDecisions` Use an existing structured-output model for routing and review without a separate Decisions API.
- `aiSdkUsage` Normalize AI SDK usage fields into a metered `Sample` shape.

### Types

- `AgentTools` Tools accepted by the AI SDK adapter.
- `AiSdkConnection` A configured AI SDK connection for model selection and generation.
- `AiSdkModel` A single AI SDK model connected to the agent.
  - `jev` Classify requests and review proposals using the configured decision model.
- `GenerationUsage` Token usage attributed to the model that generated a reply.
- `ModelProvider` AI SDK models already instantiated by the application.
  - `jev` Classify requests and review proposals using the configured decision model.

## @agent-inside/core/openrouter

### Values

- `catalogRates` Load eligible text token rates from the OpenRouter model catalog.
- `openRouter` Preset connection for the managed assistant: Jev, three tiers and optional catalog pricing.
  - `prices` Current prices per model for cost-aware routing.
  - `model` Resolve a model id to a LanguageModel.
  - `jev` The classification and review function.
- `openRouterJev` Use OpenRouter for Jev decisions.
- `openRouterProvider` Connect OpenRouter models to the AI SDK adapter.
  - `model` Resolve an OpenRouter model ID to an AI SDK language model.
  - `jev` Classify requests and review proposals using OpenRouter Decisions.

## @agent-inside/core/vercel

### Values

- `vercelGateway` Vercel AI Gateway with Jev decisions and three tool-calling model tiers.
  - `prices` Current prices per model for cost-aware routing.
  - `model` Resolve a model id to a LanguageModel.
  - `jev` The classification and review function.

## @agent-inside/core/testing

### Values

- `testBudgetStore` Verify that a custom `BudgetStore` satisfies Agent Inside's transactional update, key-isolation, concurrency, and monthly-budget settlement contracts.
- `testThreadStore` Verify that a custom `ThreadStore` satisfies Agent Inside's persistence, key-isolation, locking, and approval/idempotency contracts.

### Types

- `BudgetStoreFactory` Create a budget store for contract testing.
- `StoreTestOptions` Configure the thread store contract tests.
- `ThreadStoreFactory` Create a thread store for contract testing.

## @agent-inside/mcp

### Values

- `createMcpServer` Serves portable tools over HTTP using the supplied bearer authenticator. Serves portable tools with host-provided access over HTTP or an existing MCP SDK transport.

### Types

- `AuthenticatedMcpServer` Handles HTTP requests using the configured bearer authenticator to determine tool access.
  - `handle` Authenticate and handle an MCP request.
- `AuthenticatedMcpServerOptions` Configures an HTTP MCP server with an authenticator that resolves access from each request.
  - `sdk` Build a fresh official McpServer for each authorized HTTP request.
  - `sdk().close` Release the SDK server after the request completes.
- `McpAuth` Resolves bearer credentials to a tool context or an HTTP response. Change `accessVersion` whenever effective access changes.
  - `authenticate` Resolve MCP request credentials or return an authentication response.
  - `authenticate().consumeApproval` Match this principal's exact, unexpired approval once and return its business idempotency key.
- `McpRequestOptions` Supplies trusted tool context and approval handling. Set `consumeApproval` to null to hide actions.
  - `consumeApproval` Match this principal's exact, unexpired approval once and return its business idempotency key.
- `McpServer` Handles requests or registers tools on a fresh SDK server using access supplied by the host.
  - `register` Attach to a fresh official McpServer before connecting an SDK transport.
  - `register().close` Release the SDK server after the request completes.
  - `handle` Handle an MCP request with caller-provided access.
- `McpServerOptions` Configures portable tools for a host that supplies trusted access on each request or SDK registration.
  - `sdk` Build a fresh official McpServer for each authorized HTTP request.
  - `sdk().close` Release the SDK server after the request completes.

## @agent-inside/otel

### Values

- `openTelemetry` Creates an `onEvent` listener for `agent.run` and `agent.runStreamed` that records spans, durations and token counts.
