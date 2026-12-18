// The native control receives no classifier, reviewer, reference answers or system prompt.
import { generateText, jsonSchema, Output, stepCountIs } from 'ai';
import { z } from 'zod';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { bindTools } from '@agent-inside/core/tools';
import { pathToFileURL } from 'node:url';
import { modelSchema } from '../../sdk/typescript/core/dist/tools/schema.js';
import { inventory, questions, run } from './wine.mjs';

export async function nativeWine(model, variant = 'native') {
  const messages = [],
    turns = [];
  let turn;
  const reads = inventory(
    call => turn.calls.push(call),
    () => (turns.length >= 3 ? 7 : 8),
  );
  const definitions = bindTools(reads);
  // Order-only experiment. Start with reverse registration order to avoid
  // accidentally putting the primary first in all three controls.
  if (variant === 'reverse' || variant === 'primary') {
    definitions.reverse();
    if (variant === 'primary') definitions.sort((a, b) => Number(b.name === 'stock') - Number(a.name === 'stock'));
  }
  if (variant === 'schema')
    definitions.find(t => t.name === 'stock').parameters.properties.sku.description =
      'Omit for a list. Specify only for a single wine.';
  const tools = Object.fromEntries(
    definitions.map(({ name, description, parameters, execute }) => {
      let strict;
      if (['derived', 'screen', 'reverse', 'primary'].includes(variant)) strict = modelSchema(parameters).strict;
      if (variant === 'optional') strict = false;
      return [
        name,
        {
          description,
          strict,
          inputSchema: jsonSchema(parameters),
          execute: input => execute(input, {}),
        },
      ];
    }),
  );
  const output =
    variant === 'screen'
      ? Output.object({
          schema: z.object({
            message: z.string(),
            wineCards: z.array(z.object({ sku: z.string(), name: z.string() })),
          }),
        })
      : undefined;
  for (const question of questions) {
    turn = { question, calls: [] };
    messages.push({ role: 'user', content: question });
    const start = performance.now();
    const result = await generateText({
      model,
      tools,
      messages,
      output,
      stopWhen: stepCountIs(5),
      maxRetries: 0,
      maxOutputTokens: 1200,
    });
    messages.push(...result.response.messages);
    const ms = Math.round(performance.now() - start);
    turns.push({
      ...turn,
      text: result.text,
      steps: result.steps.length,
      ms,
      ...(output && { screen: result.output }),
    });
  }
  return turns;
}

if (import.meta.main) {
  const [, , flag, path, id] = process.argv;
  const variants = ['native', 'agent', 'single', 'optional', 'schema', 'derived', 'screen', 'reverse', 'primary'];
  if (flag !== '--live' || !path || !variants.includes(id))
    throw Error('Expected --live <metered adapter path> ' + variants.join('|'));
  const adapter = await import(pathToFileURL(path).href);
  const session = await adapter.connect({ suite: 'wine', id, channel: 'sdk' });
  try {
    const live = session.connection;
    const model = live.provider.models.routine;
    const turns =
      id === 'agent' || id === 'single'
        ? (await run({ channel: 'sdk', live: id === 'single' ? { provider: aiSdk(model) } : live })).turns
        : await nativeWine(model, id);
    // Preserve the evidence even when the billing service cannot settle immediately.
    // The replay's exact string checks do not grade formatted live answers.
    for (const { question, calls, text, steps, stages, ms, screen } of turns)
      console.log(JSON.stringify({ id, question, calls, text, steps, stages, ms, screen }));
  } finally {
    try {
      console.log(JSON.stringify({ id, measurement: await session.settle() }));
    } finally {
      await session.close();
    }
  }
}
