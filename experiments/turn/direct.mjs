// Only the synthetic ledger tools are wired here. No application writes.
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { readChoice } from '@agent-inside/core/experimental/agent';
import { initSync, Turn } from './dist/turn_probe.js';
import { replyKind, replyTools, languageInstructions } from '../../packages/core/dist/tools/replies.js';
import { evidenceInstructions } from '../../packages/core/dist/tools/reads.js';
import { reviewQuestion } from '../../packages/core/dist/loop/repair.js';

initSync({ module: readFileSync(new URL('./dist/turn_probe_bg.wasm', import.meta.url)) });

function invalid(code) {
  throw Object.assign(Error(code), { code });
}

export async function direct({ provider, tools, instructions, limits, question, signal, selected }) {
  const { transport, jev } = provider(provider.models);
  const replies = replyTools().tools;
  const catalog = Object.keys(tools).map(name => ({ name, kind: 'read', fields: { day: 'integer' } }));
  const turn = new Turn(limits.maxSteps, JSON.stringify(catalog));
  const step = (value, metadata) => JSON.parse(turn.step(JSON.stringify({ value, ...metadata })));
  const receipt = ({ tokens, cost }) => ({ tokens, charge: { cost } });
  const evidence = [];
  let messages, terminal, rejected, pending;
  try {
    let request = step(null, { maxTokens: limits.maxTokens });
    for (;;) {
      signal.throwIfAborted();
      if (request.generate) {
        const g = request.generate;
        if (g.delayMs) await delay(g.delayMs, undefined, { signal });
        const offered = [...(g.replies ? replies : []), ...g.tools.map(name => tools[name])]
          .filter(tool => !g.required || tool.name === g.required);
        const system = [g.replies && languageInstructions, g.repair, instructions + ' ' + evidenceInstructions];
        messages = system.filter(Boolean).map(content => ({ role: 'system', content }));
        const input = [...messages, { role: 'user', content: question }];
        for (const data of [evidence.length && { evidence }, rejected]) {
          if (data) {
            const message = { role: 'user', content: JSON.stringify(data) };
            messages.push(message);
            input.push(message);
          }
        }
        rejected = undefined;
        // A selection is tentative. Do not expose partial arguments or answer text.
        const announce = selected && (async name => {
          if (!signal.aborted && g.tools.includes(name)) await selected(name);
        });
        const result = await transport({ input, tools: offered, model: provider.models[g.tier],
          required: g.required ?? undefined, maxParallelReads: limits.maxParallelReads, signal }, announce);
        signal.throwIfAborted();
        if (result.status === 'unavailable') {
          request = step(null, { ...receipt(result), failure: {
            reason: result.reason, retryAfterMs: result.retryAfterMs, replaySafe: true,
          } });
          continue;
        }
        if (!result.calls?.length) invalid(result.rejection ?? 'empty_generation');
        pending = result.calls.values();
        const calls = result.calls.map(({ name, args }) => ({ name, args }));
        terminal = undefined;
        for (const call of calls) {
          const tool = offered.find(t => t.name === call.name);
          if (!tool || !await tool.validate(call)) invalid('invalid_call');
          if (replyKind(tool)) {
            if (calls.length !== 1) invalid('mixed_reply');
            terminal = { tool, call };
          }
        }
        request = step(terminal ? { text: terminal.call.args.message } : { calls }, receipt(result));
      } else if (request.review) {
        // Reviews follow proposal order. Preserve provider IDs for Jev only.
        const call = pending.next().value;
        const tool = terminal?.tool ?? tools[call.name];
        const kind = replyKind(tool);
        const review = kind && kind !== 'answer' ? reviewQuestion(kind) : JSON.parse(request.rubric);
        const proposal = kind === 'answer' ? { answer: request.review.text } : { calls: [call] };
        const state = { question, messages, proposal, description: tool.description };
        if (!kind) state.parameters = { day: tool.parameters.properties.day.description };
        const result = await jev({ state, questions: { review } }, signal);
        const verdict = readChoice(result?.answers, 'review', review)?.choice;
        if (!verdict) invalid('invalid_review');
        if (verdict === 'arguments') rejected = { rejectedArguments: call.args };
        request = step(verdict, receipt(result));
      } else if (request.execute) {
        const rows = await Promise.all(request.execute.map(async call => {
          const tool = tools[call.name];
          signal.throwIfAborted();
          return { name: call.name, args: call.args, result: await tool.read(call, {}) };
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
