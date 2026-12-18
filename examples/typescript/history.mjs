// Two independent storage choices for the same stock question.
import assert from 'node:assert/strict';
import { messageHistory } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { createTranscriptArchive } from '@agent-inside/core/context';
import { tools } from './support/inventory.mjs';
import { localProvider } from './support/local-provider.mjs';

// A host that owns the database loads authorized pairs in chronological order.
const history = messageHistory([
  { id: 'q', role: 'user', content: 'red' },
  { id: 'a', role: 'assistant', content: 'red: 11 bottles' },
]);
const agent = createAgent({
  model: aiSdk(localProvider),
  tools,
  storage: { conversations: history.conversations },
});
const current = await agent.run('red', { threadId: history.threadId, scope: ['demo-shop', 'staff'] });
assert.equal(current.text, 'red: 12 bottles');
console.log('Fresh lookup', current.text);

// When only the device can decrypt the rows, fetch pages newest first.
// Never present an incomplete page as proof that no earlier answer exists.
const archive = createTranscriptArchive('before-current');
const offline = new Error('offline');
try {
  await archive.extend(async () => {
    throw offline;
  });
} catch (error) {
  if (error !== offline) throw error;
}
assert.equal(archive.status(), 'incomplete');
assert.equal(archive.canCompact([]), false);
if (archive.retryable()) {
  await archive.extend(async cursor => {
    assert.equal(cursor, 'before-current');
    return {
      items: [
        { id: 'a', speaker: 'assistant', replyTo: 'q', text: 'red: 11 bottles' },
        { id: 'q', speaker: 'user', text: 'red' },
      ],
    };
  });
}
assert.equal(archive.status(), 'complete');
const previous = archive.history([]).at(-1);
assert.equal(previous.text, 'red: 11 bottles');
console.log('Previous answer', previous.text);
