// Read-only Workers binding for the private turn experiment.
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { readChoice } from '@agent-inside/core/experimental/agent';
import { initSync, Turn } from './dist/turn_probe.js';
import { replyKind, replyTools, languageInstructions } from '../../packages/core/dist/tools/replies.js';
import { agentInput, dispatchCall, signature } from '../../packages/core/dist/tools/arguments.js';
import { checkReads, evidenceInstructions, isRead } from '../../packages/core/dist/tools/reads.js';
import { invalidCallIds } from '../../packages/core/dist/loop/turn.js';

initSync({ module: readFileSync(new URL('./dist/turn_probe_bg.wasm', import.meta.url)) });

function invalid(code) {
  throw Object.assign(Error(code), { code });
}

// The adapter supports the same closed scalar inputs as the Rust catalog.
function catalogFor(tools) {
  checkReads(Object.values(tools));
  return Object.entries(tools).map(([name, tool]) => {
    const { properties, required = [], additionalProperties } = tool.parameters;
    const fields = Object.entries(properties);
    if (!isRead(tool) || name !== tool.name || additionalProperties !== false ||
        fields.some(([key]) => !required.includes(key))) invalid('unsupported_tool');
    return { name, kind: 'read', fields: Object.fromEntries(fields.map(([key, field]) => [key, field.type])) };
  });
}

async function prepare(result, offered) {
  if (!result.calls?.length) return { rejection: result.rejection ?? 'empty_generation' };
  if (invalidCallIds(result.calls.map(call => call.id)).size) return { rejection: 'invalid_call' };
  // Reuse the exact validated call for review and dispatch, including
  // provider IDs. Only normalized names and arguments cross into Rust.
  const pending = [];
  for (const source of result.calls) {
    const tool = offered.find(t => t.name === source.name);
    const call = dispatchCall(source, 'agent');
    if (!tool || !await tool.validate(call)) return { rejection: 'invalid_call' };
    if (replyKind(tool) && result.calls.length !== 1) return { rejection: 'mixed_reply' };
    pending.push({ tool, call });
  }
  const first = pending[0];
  const reply = replyKind(first.tool);
  const proposal = reply ? { text: first.call.args.message, reply }
    : { calls: pending.map(({ call }) => ({ name: call.name, args: call.args })) };
  const lookup = approved => 'text' in approved ? first
    : pending.find(({ call }) => signature(call) === signature(approved));
  return { proposal, lookup };
}

function reviewInput(question, messages, request, tool, call) {
  const kind = replyKind(tool);
  const review = JSON.parse(request.rubric);
  const proposal = kind === 'answer' ? { answer: request.review.text } : { calls: [structuredClone(call)] };
  const state = { question, messages, proposal, description: tool.description };
  if (!kind) {
    // A transformed field may no longer have its original units.
    const fields = Object.entries(tool.parameters.properties)
      .filter(([key, field]) => typeof field.description === 'string' && agentInput(call)[key] === call.args[key]);
    if (fields.length) state.parameters = Object.fromEntries(fields.map(([key, field]) => [key, field.description]));
  }
  return { state, questions: { review } };
}

export async function direct({ provider, tools, instructions, limits, question, signal, selected, onRejected }) {
  // Wasm coerces steps to u32 and JSON maps non-finite numbers to null.
  // Reject lossy inputs before Rust applies the turn policy.
  if (!Number.isInteger(limits.maxSteps) || limits.maxSteps < 1 || limits.maxSteps > 0xffffffff ||
      (limits.maxParallelReads !== undefined && !Number.isFinite(limits.maxParallelReads)) ||
      (limits.maxTokens !== undefined && !Number.isFinite(limits.maxTokens))) invalid('invalid_limit');
  const { transport, jev } = provider(provider.models);
  const replies = replyTools().tools;
  const turn = new Turn(limits.maxSteps, JSON.stringify(catalogFor(tools)));
  const step = (value, metadata) => JSON.parse(turn.step(JSON.stringify({ value, ...metadata })));
  const receipt = ({ tokens, cost }) => ({ tokens, charge: { cost } });
  const evidence = [];
  let messages, pending, reduced;
  try {
    let request = step(null, { maxTokens: limits.maxTokens, maxParallelReads: limits.maxParallelReads ?? 1 });
    for (;;) {
      signal.throwIfAborted();
      if (request.rejection) onRejected?.(request.rejection);
      if (request.generate) {
        const g = request.generate;
        if (g.delayMs) await delay(g.delayMs, undefined, { signal });
        const offered = [...(g.replies ? replies : []), ...g.tools.map(name => tools[name])]
          .filter(tool => !g.required || tool.name === g.required);
        const system = [g.replies && languageInstructions, g.repair, instructions + ' ' + evidenceInstructions];
        messages = system.filter(Boolean).map(content => ({ role: 'system', content }));
        const input = [...messages, { role: 'user', content: question }];
        if (g.reduced) reduced = g.reduced.flat();
        const message = data => ({ role: 'user', content: JSON.stringify(data) });
        if (evidence.length) {
          const original = message({ evidence });
          messages.push(original);
          input.push(reduced ? message({ evidence: evidence.map((row, i) =>
            i < reduced.length ? { ...row, result: reduced[i] } : row) }) : original);
        }
        if (g.rejectedArguments) {
          const rejected = message({ rejectedArguments: g.rejectedArguments });
          messages.push(rejected);
          input.push(rejected);
        }
        // A selection is tentative. Do not expose partial arguments or answer text.
        const announce = selected && (async name => {
          if (!signal.aborted && g.tools.includes(name)) await selected(name);
        });
        const result = await transport({ input, tools: offered, model: provider.models[g.tier],
          required: g.required ?? undefined, maxParallelReads: g.maxParallelReads, signal }, announce);
        signal.throwIfAborted();
        if (result.status === 'unavailable') {
          request = step(null, { ...receipt(result), failure: {
            reason: result.reason, retryAfterMs: result.retryAfterMs, replaySafe: true,
            results: result.reason === 'context_length_exceeded' ? [evidence.map(row => row.result)] : undefined,
          } });
          continue;
        }
        pending = await prepare(result, offered);
        request = step(pending.proposal ?? null, { ...receipt(result), rejection: pending.rejection });
      } else if (request.review) {
        const { tool, call } = pending.lookup(request.review);
        const input = reviewInput(question, messages, request, tool, call);
        const result = await jev(input, signal);
        const verdict = readChoice(result?.answers, 'review', input.questions.review)?.choice;
        if (!verdict) invalid('invalid_review');
        request = step(verdict, receipt(result));
      } else if (request.execute) {
        const rows = await Promise.all(request.execute.map(async approved => {
          const { tool, call } = pending.lookup(approved);
          signal.throwIfAborted();
          return { name: call.name, args: call.args, result: await tool.read(call, { abortSignal: signal }) };
        }));
        evidence.push(...rows);
        request = step(rows.map(row => row.result));
      } else {
        return { text: request.complete, errorCode: request.stop, usage: request };
      }
    }
  } finally {
    turn.free();
  }
}
