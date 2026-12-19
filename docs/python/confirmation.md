# Pause and resume an action

A guest wants to change a reservation from two to three. Show the change
from ¥11,500 to ¥15,500 before saving. If the price changes during approval, ask again. The booking
service must check the caller’s permissions and the version in the same transaction.

## Define the action

Mark writes with `@tool(kind=ToolKind.ACTION)` and register them in `tools`. Your app owns persistence and idempotency.
For [unversioned actions](api.md#agent), only a literal `True` from
`approve(name, args)` permits execution.

Set `contract_version` to bind every action on this agent to the preview
the user approved. In this mode, `approve(pending)` receives the full preview.
The journal must preserve the preview and its revision. Resuming a pending
or claimed record without them returns `thread_conflict`.
Each action accepts a keyword-only `expected_version`
from the runtime. The model supplies only the business arguments.

Bind `reservations` and `journal` to the authenticated caller. Inside your async handler,
use the same `operation_id` for the write and the journal.

```python
from agent_inside import Agent, ToolKind, tool

async def change_booking(model, question, reservations, operation_id, journal, approve):
    @tool(kind=ToolKind.ACTION)
    async def update_reservation(reservation_id: str, guests: int, *, expected_version: str):
        return await reservations.update_if_current(
            reservation_id, guests, expected_version, operation_id
        )

    agent = Agent(model, tools=[update_reservation], contract_version="1", approve=approve)
    return await agent.run(question, operation=operation_id, journal=journal)
```

## Resume the operation

For a stored conversation, use [thread.resume](conversations.md#resume-an-action).
For a standalone `agent.run`, run again with the same question, ID and journal.
If you supply a budget, give it a stable, nonempty `scope` string that
identifies the account and billing policy. Changing, removing or adding
a scope prevents approval and reconciliation of an existing operation.

- If the action declares a [preview](tools.md#preview-a-change), both paths use that function. Otherwise `journal.preview(name, args)` reads the current revision, summary and changes.
- `approve(pending)` checks consent for that exact record. Return `False` to
  defer. On approval,
  return the record under `approved` with current `authorized`, `valid` and
  `revision` facts. A changed preview requires new consent.
- `journal.pending(record)` stores a deferred request or verifies an identical pending record.
  When the preview changes, atomically replace only the previous pending
  record for the same operation after checking it still matches the record loaded.
  Return literal `True` on success. Any other result, including `None`, stops the run with `thread_conflict`. Never overwrite a claim.
- `journal.claim(record)` rechecks permission and expiry, atomically claims
  the operation and returns the acquired record under `claimed` with those
  same facts. Return `False` if the claim fails.
- Recheck permission at commit. Store the receipt with the update. Return
  a string on success or `{"status": "version_conflict"}` if the conditional
  update failed. Start a new operation for a confirmed conflict. If the
  response is lost, `journal.load()` must return the saved claim so
  `journal.reconcile(call)` can look up the receipt without another write.

The [recovery example](examples.md#inspect-a-recovery) shows how a lost response is reconciled.
See the [SQLite reservation tests](../../sdk/python/tests/test_agent.py) for versioned writes.
The [unversioned journal](../../runtime/README.md#resume-a-pending-approval) uses a different `claim` callback that returns `True` on success.

## Cancel before dispatch

From an authenticated application route, use
`await thread.discard(run_id, context=shop, operation=key, journal=journal)`
for a checkpointed request. The conversation owner can withdraw that exact
pending request even after losing permission to execute it or after the
action contract changes. This also works if the first pending record was
saved but its acknowledgement was lost. The thread saves a comparison
key before the journal write. This never authorizes execution.

For a standalone chat or MCP operation, the host owns cancellation.
When using a budget, also pass the original `budget` to `discard`.
Both `discard` and a negative `resume` require `journal.cancel(expected, replacement)` to atomically compare
the entire pending record and persist the cancelled replacement only on a
match. Return literal `True` on success. Recheck ownership in that transaction.

If a thread stops before any journal entry exists, `discard` calls
`journal.cancel(None, replacement)`. In the same transaction, verify the
owner and insert the cancellation only if the operation ID is still unused.
An existing pending record or claim must win over this insert.

If the journal saves the cancellation but the thread store fails, retry
`discard` with the same IDs. A matching cancellation lets the thread finish
clearing its checkpoint without writing to the journal again.

Keep the cancelled record under the original ID so retries return `cancelled`.
A stale decision or a claim cannot be cancelled this way. Reconcile any
claimed operation before starting a new one. Closing a stream or declining
an MCP approval recheck does not cancel an existing business operation.
