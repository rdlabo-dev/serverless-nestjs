# Use a custom request and propose screen actions

## Register a catalog once

Reuse the same tools for [chat and MCP](tools.md#restrict-a-screen-to-the-current-shop).
The [inventory example](../../examples/typescript/screen.mjs) accepts a JSON POST
with `{"message":"How many red bottles?"}`. Authenticate the caller and pass
the authorized shop service as `context` on each call.

## Custom requests

For a different body, enforce your size limit and parse JSON in the HTTP handler.
Validate it once with your application's input schema. For example, with Zod,
use `const input = await schema.safeParseAsync(body)`. Return HTTP 400 for
invalid input. Pass `input.data.message` to `run` and forward the request signal.
Derive access and available controls from trusted application state.

## Optional controls

Install `zod@^4.5.4` to use `screenStep`. Supply visible controls to the model
and use that same list to validate its proposal.

```ts
import { createAgent } from '@agent-inside/core';
import { screenStep } from '@agent-inside/core/context/schema';

const agent = createAgent({ model, tools });
const controls = [{ id: 1, kind: 'open', label: 'Reservation' }] as const;
const turn = await agent.run(request, {
  context: session.shop,
  ephemeral: { controls: [...controls] },
  output: screenStep(controls),
});
if (turn.finishReason !== 'completed') return turn.toResponse();
return turn.toResponse({ serialize: value => value });
```

The proposal can edit visible input fields or name one action. With no
controls, only empty fields and a null action are valid. The application
displays the proposal and rechecks access and values on submission.

## Structured replies in the restaurant app

Use [typed output](structured.md) for a reservation card. Keep the reservation
write behind the application's usual approval and validation checks.

## Using a custom HTTP transport

Use the [HTTP guide](http.md) for JSON and streaming responses. Handle
non-completed turns before serializing a card.

## Ground an answer in the selected record

Load the selected record after checking access. Pass only the fields the
model may see in `ephemeral`. Keep private services in `context`. If a tool
must be scoped to that record, bind the authorized service to it in the host.
