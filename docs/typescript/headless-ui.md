# Show an approval card

Use the [browser controller](../../examples/typescript/approval-chat.mjs) with
the [booking action](confirmation.md). It keeps one conversation in memory.
Create a fresh controller when the signed-in user or conversation changes.

```js
import { createApprovalChat } from './approval-chat.mjs';

const chat = createApprovalChat({ chatEndpoint: '/chat', resumeEndpoint: '/resume' });
const unsubscribe = chat.subscribe(() => render(chat.getSnapshot()));
await chat.send('Change my booking to three guests.');
```

Show `messages` as text and `stage` as progress. Only enable chat input in
`idle`. In `awaiting_approval`, display the summary, every change, warnings
and expiry. Bind each button to the ID of the card the user actually saw.

```js
function showCard({ interrupt }) {
  const { interruptId } = interrupt;
  renderCard(interrupt, {
    approve: () => chat.decide(interruptId, true),
    decline: () => chat.decide(interruptId, false),
  });
}
```

Clear the card while resuming. A changed price produces a new card and
requires another click. In `error`, stop and [check the outcome](confirmation.md#reconcile-an-uncertain-write)
before continuing. Call `unsubscribe()` when the view closes.

## Connect your endpoints

Use your existing authenticated fetch wrapper, including CSRF protection,
for both endpoints. Pass it as `fetch` to the controller.

- `/chat` accepts `{ message }`. Keep the thread ID in the authenticated
  [server session](http.md) and return `runStreamed(...).toResponse()`.
- `/resume` accepts exactly `{ threadId, interruptId, approved }`. Validate
  the body, match the thread against that session and resolve the current
  scope and context on the server. Call `agent.resumeThread(threadId, { scope })`,
  then return `(await thread.resume({ interruptId, approved }, { context })).toResponse()`
  as JSON. Send no model text or tool arguments as approval.

## Subscribe in your UI

- React: `useSyncExternalStore(chat.subscribe, chat.getSnapshot)`
- Vue: `const state = shallowRef(chat.getSnapshot()); onScopeDispose(chat.subscribe(() => { state.value = chat.getSnapshot(); }));`
- Angular: `const state = signal(chat.getSnapshot()); destroyRef.onDestroy(chat.subscribe(() => state.set(chat.getSnapshot())));`
