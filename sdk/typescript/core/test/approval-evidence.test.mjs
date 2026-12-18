import assert from 'node:assert/strict';
import test from 'node:test';
import { z } from 'zod';
import { createAgent, tool } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { lockedStore } from './action-fixture.mjs';
import { replay } from '../../../../eval/replay.mjs';

for (const workers of [false, true])
  for (const approved of [true, false]) {
    test((workers ? 'workers' : 'sdk') + ' hands off only the last durable approval status ' + approved, async () => {
      const store = lockedStore();
      let writes = 0,
        first = true;
      const generations = [],
        reviews = [];
      const connection = replay(
        {
          next(input) {
            generations.push(JSON.stringify(input));
            if (first) {
              first = false;
              return { name: 'update', args: { sku: 'private-sku' } };
            }
            return { text: 'Noted.' };
          },
          review(_, input) {
            reviews.push(JSON.stringify(input));
            return 'accept';
          },
        },
        workers,
      );
      const model = workers ? connection : { ...aiSdk(connection.model('routine')), jev: connection.jev };
      const controller = new AbortController();
      const update = tool({
        kind: 'action',
        approval: 'required',
        description: 'Update stock',
        inputSchema: z.strictObject({ sku: z.string() }),
        preview() {
          return { summary: 'private-title', revision: 'private-version', changes: {} };
        },
        execute() {
          writes++;
          controller.abort();
        },
      });
      function build() {
        return createAgent({
          instructions: 'Use the current shop.',
          recentCount: 0,
          model,
          tools: { update },
          storage: { conversations: store },
          execution: { interrupts: true, version: '1' },
        });
      }
      const options = { scope: ['tenant', 'member'] };
      let thread = build().startThread(options);
      const pending = thread.runStreamed('Update it');
      const body = await (await pending.toResponse()).text();
      const {
        interrupt: { interruptId },
      } = await pending.result;
      assert.ok(body.includes(interruptId));
      assert.doesNotMatch(body, /private-sku|private-version/);
      assert.equal(writes, 0);
      const decision = await thread.resume({ interruptId, approved }, { signal: controller.signal });
      assert.equal(decision.finishReason, approved ? 'cancelled' : 'completed');
      assert.equal(writes, Number(approved));
      generations.length = reviews.length = 0;
      thread = build().resumeThread(thread.id, options);
      const turn = await thread.run('Wait', { ephemeral: { selected: 'visible-item' } });
      assert.equal(turn.text, 'Noted.');
      for (const inputs of [generations, reviews]) {
        assert.equal(inputs.length, 1);
        const [input] = inputs;
        const evidence = {
          previousApproval: { status: approved ? 'completed' : 'declined', pending: false },
        };
        assert.ok(input.includes(JSON.stringify(JSON.stringify(evidence)).slice(1, -1)));
        assert.ok(input.includes('visible-item'));
        // Resolve the prior approval and apply app guidance before untrusted screen data.
        assert.ok(input.indexOf('Use the current shop.') >= 0);
        assert.ok(input.includes('pendingTurns'));
        assert.ok(input.indexOf('Use the current shop.') < input.indexOf('pendingTurns'));
        assert.ok(input.indexOf('Use the current shop.') < input.indexOf('visible-item'));
        for (const secret of [interruptId, 'private-sku', 'private-version', 'private-title'])
          assert.equal(input.includes(secret), false);
      }
      assert.equal(JSON.stringify([...store.rows.values()]).includes('previousApproval'), false);
      generations.length = reviews.length = 0;
      await thread.run('Another question');
      assert.equal(JSON.stringify([generations, reviews]).includes('previousApproval'), false);
      assert.equal(writes, Number(approved));
    });
  }
