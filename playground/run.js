import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { demos } from './demos.js';

export async function connect(kind, key) {
  if (!key.trim()) throw Error('Missing key');
  if (kind === 'OpenRouter')
    return (await import('@agent-inside/core/openrouter')).openRouter(key.trim(), { pricing: false });
  if (kind === 'Vercel') return (await import('@agent-inside/core/vercel')).vercelGateway(key.trim());
  throw Error('Unknown provider');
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
            difficulty: choice(turn.direct && turn.question === 'Cases' ? 'reasoning' : 'routine'),
            read: choice(turn.direct || turn.name === 'reserve' ? 'other' : turn.name),
          },
        };
      const wrong = turn.correct && state.proposal.calls?.[0]?.args.sku === 'blue';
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
          let text;
          if (turn.direct && turn.question === 'Use six') {
            if (!JSON.stringify(prompt).includes('12 red bottles in stock.')) throw Error('Missing history');
            text = 'Six bottles would remain.';
          } else if (turn.direct && turn.question === 'Cases') text = 'Two cases of six cover the order.';
          else if (done && turn.trace.result !== 'rejected') text = demo.answer(turn.args, turn.trace.result);
          const input = turn.correct && !turn.attempt++ ? { sku: 'blue' } : turn.args;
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

export function createSession(id, provider) {
  const demo = demos[id];
  const guide = id === 'walkthrough';
  if (guide && provider) throw Error('Scripted walkthrough only');
  let turn,
    hasStock = false;
  const current = () => turn;
  const model = aiSdk(observe(provider ?? scripted(demo, current), current));
  const onEvent = event => {
    if (
      event.type.endsWith('.completed') ||
      ['run.started', 'route.selected', 'tool.rejected', 'interrupt.created'].includes(event.type)
    )
      turn.trace.events.push(event);
  };
  const options = { model, tools: demo.tools, onEvent, limits };
  const thread = demo.auth
    ? createAgent({ ...options, auth: demo.auth }).startThread({ principal: 'alice' })
    : createAgent(options).startThread();
  return {
    /** @returns {Promise<import('./src/trace').Trace | null>} */
    async ask(question) {
      const args = provider ? undefined : demo.parse(question);
      if (!provider && (!args || (guide && question === 'Use six' && !hasStock))) return null;
      const name =
        guide && question === 'Reserve'
          ? 'reserve'
          : id === 'shared' && /^shortage /i.test(question)
            ? 'shortage'
            : Object.keys(demo.tools)[0];
      const trace = { model: [], reviews: [], events: [] };
      turn = {
        trace,
        name,
        args,
        question,
        attempt: 0,
        direct: guide && ['Cases', 'Use six'].includes(question),
        correct: guide && ['Check red', demo.question].includes(question),
      };
      const exhausted = guide && question === 'Budget';
      const reply = exhausted
        ? await createAgent({ ...options, budget: { limitTokens: 10, usedTokens: 10 } }).run('Check stock.')
        : await thread.run(question);
      const status = reply.toResponse().status;
      if (turn.correct && reply.finishReason === 'completed') hasStock = true;
      const answer =
        exhausted && status === 429
          ? 'Budget exhausted. HTTP 429 before classification.'
          : reply.finishReason === 'completed' || !provider
            ? reply.text
            : 'Run failed. Check your key, provider access and usage limits.';
      return { ...trace, answer, status, finishReason: reply.finishReason, usage: reply.usage };
    },
  };
}

export const run = (id, question) => createSession(id).ask(question);
