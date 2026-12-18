# Start a structured conversation

Use the same agent for text and typed results. Set `output` on the run
that needs a particular shape. See the [inventory example](../../examples/typescript/structured.ts).

```ts
import { createAgent } from '@agent-inside/core';
import { z } from 'zod';

const agent = createAgent({ model, tools });
const output = z.strictObject({ message: z.string(), options: z.array(z.string()) });
const turn = await agent.run('Which tables are available?', { output });
if (turn.finishReason !== 'completed') return turn.toResponse();
return turn.toResponse({ serialize: value => value });
```

### Reply language and choices

Use the user's language for display text. Express constraints on choices in
the schema. Use [screenStep](screen.md#optional-controls) to limit proposals
to the current controls.

### Connect reads and custom replies

Register the [tools](tools.md) once and supply authorized services in
`context` for each run. Check the [run outcome](invocation.md#get-a-typed-result)
before rendering. A valid card alone does not confirm a booking.
