# Headless approval UI recipe

Agent Inside keeps UI concerns out of the SDK instead of maintaining separate
React, Vue, and Angular hook packages. `@agent-inside/core/client` handles SSE
framing, progress, and error normalization; a small framework-neutral
controller owns your view state and approval card lifecycle.

See [Pause and resume an action](confirmation.md) for the server-side
`interrupt` / `resume` contract.

## Framework-neutral state controller

```ts
import type { Interrupt } from '@agent-inside/core';
import { createAgentClient } from '@agent-inside/core/client';

export type ChatPhase = 'idle' | 'streaming' | 'awaiting_approval' | 'resuming' | 'error';

export interface ApprovalChatState {
  phase: ChatPhase;
  threadId?: string;
  progressStage?: string;
  messages: Array<{ role: 'user' | 'assistant'; text: string }>;
  pendingInterrupt?: Interrupt;
  error?: string;
}

export function createApprovalChat(options: {
  chatEndpoint: string;
  resumeEndpoint: string;
  fetch?: typeof fetch;
}) {
  const client = createAgentClient({ endpoint: options.chatEndpoint, fetch: options.fetch });
  const doFetch = options.fetch ?? globalThis.fetch;
  const listeners = new Set<() => void>();

  let state: ApprovalChatState = { phase: 'idle', messages: [] };
  const emit = (patch: Partial<ApprovalChatState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async send(prompt: string) {
      emit({
        phase: 'streaming',
        progressStage: undefined,
        error: undefined,
        messages: [...state.messages, { role: 'user', text: prompt }],
      });
      try {
        const reply = await client.send(prompt, {
          onProgress: (event) => emit({ progressStage: event.stage }),
        });
        if (reply.finishReason === 'interrupted' && reply.interrupt) {
          emit({
            phase: 'awaiting_approval',
            threadId: reply.threadId,
            progressStage: undefined,
            pendingInterrupt: reply.interrupt,
          });
          return;
        }
        const text = typeof reply.data === 'object' && reply.data && 'text' in reply.data
          ? String(reply.data.text)
          : '';
        emit({
          phase: 'idle',
          threadId: reply.threadId,
          progressStage: undefined,
          messages: [...state.messages, { role: 'assistant', text }],
        });
      } catch (err) {
        emit({ phase: 'error', progressStage: undefined, error: err instanceof Error ? err.message : 'Request failed' });
      }
    },

    async decide(approved: boolean) {
      const interrupt = state.pendingInterrupt;
      if (!interrupt || !state.threadId) return;
      emit({ phase: 'resuming', error: undefined });
      try {
        // Send only explicit decision fields — never treat free-text chat input as approval.
        const res = await doFetch(options.resumeEndpoint, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            threadId: state.threadId,
            interruptId: interrupt.interruptId,
            approved,
          }),
        });
        const body = (await res.json()) as {
          finishReason?: string;
          text?: string;
          interrupt?: Interrupt;
        };
        if (!res.ok) throw new Error(body.text ?? `Resume failed (${res.status})`);
        if (body.finishReason === 'interrupted' && body.interrupt) {
          // Stale preview detected on the server: show the refreshed diff and ask again.
          emit({ phase: 'awaiting_approval', pendingInterrupt: body.interrupt });
          return;
        }
        emit({
          phase: 'idle',
          pendingInterrupt: undefined,
          messages: [...state.messages, { role: 'assistant', text: body.text ?? '' }],
        });
      } catch (err) {
        emit({ phase: 'error', error: err instanceof Error ? err.message : 'Resume failed' });
      }
    },
  };
}
```

## Bind to any UI framework

Because `getSnapshot` and `subscribe` follow the standard external-store shape,
binding takes a few lines in any framework:

- **React**: `const state = useSyncExternalStore(chat.subscribe, chat.getSnapshot);`
- **Vue**: `const state = shallowRef(chat.getSnapshot()); onScopeDispose(chat.subscribe(() => { state.value = chat.getSnapshot(); }));`
- **Angular**: `const state = signal(chat.getSnapshot()); destroyRef.onDestroy(chat.subscribe(() => state.set(chat.getSnapshot())));`

When `state.phase === 'awaiting_approval'`, render `state.pendingInterrupt.summary`,
`state.pendingInterrupt.changes`, and any `state.pendingInterrupt.warnings` with
explicit **Approve** (`chat.decide(true)`) and **Decline** (`chat.decide(false)`) buttons.
