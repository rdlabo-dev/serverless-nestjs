import { createAgent, memoryThreadStore } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { demoSession, demos } from './demos.js';

export async function connect(kind, key) {
  if (!key.trim()) throw Error('Missing key');
  if (kind === 'OpenRouter')
    return (await import('@agent-inside/core/openrouter')).openRouter(key.trim(), { pricing: false });
  if (kind === 'Vercel') return (await import('@agent-inside/core/vercel')).vercelGateway(key.trim());
  throw Error('Unknown provider');
}

function hasReply(prompt, answer) {
  return prompt.some(
    message =>
      message.role === 'assistant' &&
      message.content.some(part => {
        if (part.type !== 'text') return false;
        if (part.text === answer) return true;
        try {
          return JSON.parse(part.text)?.reply === answer;
        } catch {
          return false;
        }
      }),
  );
}

function scripted(demo, current) {
  const choice = choice => ({ type: 'choice', choice, confidence: 1 });
  return {
    models: { routine: 'routine', reasoning: 'reasoning', advanced: 'advanced' },
    async jev({ questions, state }) {
      const turn = current();
      if (questions.difficulty)
        return {
          tokens: 1,
          answers: {
            difficulty: choice(turn.reasoning ? 'reasoning' : 'routine'),
            read: choice(turn.response || turn.name === 'reserve' ? 'other' : turn.name),
          },
        };
      const wrong = turn.wrongSku && state.proposal.calls?.[0]?.args.sku === turn.wrongSku;
      return { tokens: 1, answers: { review: choice(wrong ? 'arguments' : 'accept') } };
    },
    model(modelId) {
      return {
        specificationVersion: 'v3',
        provider: 'local',
        modelId,
        supportedUrls: {},
        async doGenerate({ prompt }) {
          const turn = current();
          const done = prompt.at(-1).role === 'tool';
          if (turn.needsStock && !hasReply(prompt, turn.stockAnswer)) throw Error('Missing history');
          const text =
            turn.response ??
            (done && turn.trace.result !== 'rejected' ? demo.answer(turn.args, turn.trace.result) : undefined);
          const input = turn.wrongSku && !turn.attempt++ ? { sku: turn.wrongSku } : turn.args;
          const part = text
            ? { type: 'text', text }
            : {
                type: 'tool-call',
                toolCallId: crypto.randomUUID(),
                toolName: turn.name,
                input: JSON.stringify(input),
              };
          return {
            content: [part],
            finishReason: { unified: text ? 'stop' : 'tool-calls' },
            usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
            warnings: [],
          };
        },
      };
    },
  };
}

// Collect SDK inputs at the model boundary. Never retain request headers, provider objects or raw errors.
function observe(provider, current) {
  return {
    models: provider.models,
    async jev(input, signal) {
      const trace = current().trace;
      const result = await provider.jev(input, signal);
      if (input.questions.review)
        trace.reviews.push({
          state: input.state,
          questions: input.questions,
          decision: result?.answers?.review?.choice ?? 'unavailable',
        });
      return result;
    },
    model(id) {
      const model = provider.model(id);
      return {
        specificationVersion: model.specificationVersion,
        provider: model.provider,
        modelId: model.modelId,
        supportedUrls: model.supportedUrls,
        async doGenerate(options) {
          const trace = current().trace;
          if (options.tools?.length) trace.model = options.tools;
          const last = options.prompt.at(-1);
          if (last.role === 'tool') trace.result = last.content[0]?.output?.value;
          const result = await model.doGenerate(options);
          const call = result.content.find(part => part.type === 'tool-call');
          if (call) {
            try {
              trace.args = JSON.parse(call.input);
            } catch {
              /* SDK validates malformed proposals */
            }
          }
          return result;
        },
      };
    },
  };
}

export const limits = { maxSteps: 5, maxRetries: 0, maxTokens: 12000, maxOutputTokens: 800, timeoutMs: 60000 };

// Only one scripted request owns this store. Never resume it or dispatch a write.
function reservationDemo(options) {
  let queue = Promise.resolve();
  const conversations = {
    ...memoryThreadStore(),
    withLock(_, work) {
      const result = queue.then(work);
      queue = result.catch(() => {});
      return result;
    },
  };
  return createAgent(options)
    .threads({ conversations }, { version: '1' })
    .startThread({ scope: ['demo'] });
}

export function createSession(id, provider) {
  const demo = demos[id];
  let turn;
  const current = () => turn;
  const model = aiSdk(observe(provider ?? scripted(demo, current), current));
  function onEvent(event) {
    if (
      event.type.endsWith('.completed') ||
      ['run.started', 'route.selected', 'tool.rejected', 'interrupt.created'].includes(event.type)
    )
      turn.trace.events.push(event);
  }
  const options = { model, tools: demo.tools };
  const thread = createAgent(options).startThread(demo.context ? { scope: ['shop', 'alice'] } : {});
  return demoSession(demo, provider, async (question, call) => {
    const trace = { model: [], reviews: [], events: [] };
    turn = { trace, ...call, attempt: 0 };
    const { exhausted } = call;
    const session = call.name === 'reserve' && id === 'walkthrough' ? reservationDemo(options) : thread;
    const reply = exhausted
      ? await createAgent(options).run('Check stock.', { onEvent, limits, budget: { limitTokens: 10, usedTokens: 10 } })
      : await session.run(question, { ...(demo.context && { context: demo.context }), onEvent, limits });
    if (reply.finishReason === 'interrupted')
      trace.result = { summary: reply.interrupt.summary, changes: reply.interrupt.changes };
    const status = reply.toResponse().status;
    const answer =
      exhausted && status === 429
        ? 'Budget exhausted. HTTP 429 before classification.'
        : reply.finishReason === 'completed' || !provider
          ? reply.text
          : 'Run failed. Check your key, provider access and usage limits.';
    return { ...trace, answer, status, finishReason: reply.finishReason, usage: reply.usage };
  });
}

export function run(id, question) {
  return createSession(id).ask(question);
}
