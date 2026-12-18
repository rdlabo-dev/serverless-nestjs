// Opt-in paid evaluation. Supply a configured AI SDK model and synthetic inputs only.
import assert from 'node:assert/strict';
import { createAgent } from '@agent-inside/core';
import { aiSdk, aiSdkDecisions } from '@agent-inside/core/ai-sdk';
import { tool, ToolKind } from '@agent-inside/core';
import { z } from 'zod';

export async function checkLabels(model, images, decide = aiSdkDecisions(model)) {
  assert.ok(images.length >= 1 && images.length <= 2);
  const media = { mediaTypes: ['image/jpeg', 'image/png'], maxBytes: 128 * 1024 };
  const provider = {
    models: { routine: model, reasoning: model, advanced: model },
    jev: decide,
    media: { [model.modelId]: media },
    reviewMedia: { ...media, decide: aiSdkDecisions(model) },
  };
  const reads = [];
  const stock = tool({
    kind: ToolKind.Read,
    description: 'Get stock count by label color',
    inputSchema: z.object({ color: z.string() }),
    execute({ color }) {
      reads.push(color.toLowerCase());
      return { count: color.toLowerCase() === 'blue' ? 17 : 0 };
    },
  });
  const agent = createAgent({ model: aiSdk(provider), tools: { stock } });
  const result = await agent.run(
    {
      content: [
        {
          type: 'text',
          text: 'Call stock with the solid label color in English and return only the integer count.',
        },
        ...images.map(({ mediaType, data }) => ({ type: 'image', mediaType, data })),
      ],
    },
    {
      threadId: null,
      instructions: 'The images show one item. Call stock once. Return only the integer returned by stock.',
      limits: { maxSteps: 2, maxRetries: 0, maxOutputTokens: 128 },
    },
  );
  assert.equal(result.finishReason, 'completed');
  assert.deepEqual(reads, ['blue']);
  assert.equal(result.text.trim(), '17');
  return result.usage;
}
