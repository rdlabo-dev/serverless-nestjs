import { modelHistory } from '@agent-inside/core/structured';
import { createTranscriptArchive } from '@agent-inside/core/context';
import { createAgent, tool, ToolKind } from '@agent-inside/core';
import { handleAgent } from '@agent-inside/core/http';
import { defineProvider } from '@agent-inside/core/provider';

const history = modelHistory();
if (Object.keys(history.snapshot()).length) throw Error('Expected empty model history');

const archive = createTranscriptArchive('older');
if (archive.status() !== 'pending') throw Error('Expected a pending transcript');
await archive.extend(async () => ({ items: [] }));
if (archive.status() !== 'complete') throw Error('Expected complete history');

const shape = () => ({ type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] });
type Stock = { sku: string };
const schema = {
  '~standard': {
    version: 1 as const,
    vendor: 'fixture',
    jsonSchema: { input: shape, output: shape },
    validate(input: unknown) {
      if (input && typeof input === 'object' && 'sku' in input && typeof input.sku === 'string')
        return { value: { sku: input.sku } };
      return { issues: [{ message: 'Expected a SKU' }] };
    },
  },
};

const inputSchema: { '~standard': typeof schema['~standard'] & { types?: { input: Stock; output: Stock } } } = schema;
let reads = 0;
const stock = tool({
  kind: ToolKind.Read,
  description: 'Check stock',
  inputSchema,
  execute({ sku }) {
    reads++;
    return sku.toUpperCase() === 'RED' ? 12 : 0;
  },
});

const provider = defineProvider({
  models: 'local',
  capabilities: { local: { tools: true, maxOutputTokens: true } },
  async decide({ questions }) {
    const pick = (choice: string) => ({ type: 'choice', choice, confidence: 1 });
    return { tokens: 1, answers: questions.difficulty
      ? { difficulty: pick('routine'), read: pick('other') }
      : { review: pick('accept') } };
  },
  async generate() {
    const call = reads ? { name: 'answer_question', args: { message: '12 bottles' } }
      : { name: 'stock', args: { sku: 'red' } };
    return { tokens: 2, status: 'calls', calls: [call] };
  },
});

export const agent = createAgent({ model: provider, tools: { stock } });
const result = await agent.run('How many red bottles?');
if (reads !== 1 || result.text !== '12 bottles') throw new Error('Expected a reviewed stock answer');

const thread = agent.startThread();
const first = await thread.run('What was the count?');
const next = await agent.resumeThread(thread.id).run('Repeat that.');
if (!first.text || !next.text || first.threadId !== next.threadId) throw new Error('Thread failed without peers');

const request = new Request('https://example.test/chat', {
  method: 'POST',
  headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ message: 'Repeat the count.' }),
});
const response = await handleAgent(request, (input, signal) => agent.run(input, { signal, threadId: null }));
const body = await response.json();
if (!response.ok || body.data.text !== '12 bottles' || body.meta.threadId !== null)
  throw new Error('HTTP failed without peers');

import { summarizeRun, type RunEvent, type StreamedRun } from '@agent-inside/core';
const streamed: StreamedRun = agent.runStreamed('red');
for await (const event of streamed.events) {
  const progress: RunEvent = event;
  if (progress.type === 'run.completed') {
    if (progress.result !== await streamed.result) throw Error('Mismatched run result');
    summarizeRun(progress.result);
  }
}
if (archive.retryable()) throw Error('A complete archive cannot be retried');
