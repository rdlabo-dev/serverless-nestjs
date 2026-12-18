import { encode, record } from '../../sdk/typescript/core/dist/utils/json.js';
import { readParameters } from './worker-schema.mjs';
import { workerAction } from './worker-action.mjs';
import { resumable } from '../../sdk/typescript/core/dist/tools/confirmation.js';
import { jsonBytes } from '../../sdk/typescript/core/dist/context/outputs.js';
import { wait } from '../../sdk/typescript/core/dist/loop/generation.js';
import { readChoice } from '../../sdk/typescript/core/dist/routing/jev.js';
import { Turn } from './dist/turn_probe.js';
import { replyKind, replyTools } from '../../sdk/typescript/core/dist/tools/replies.js';
import { reviewParameters, dispatchCall, signature } from '../../sdk/typescript/core/dist/tools/arguments.js';
import { trackParallelReads } from '../../sdk/typescript/core/dist/tools/outcomes.js';
import { needsOwner } from '../../sdk/typescript/core/dist/tools/collection.js';
import { availabilityOf } from '../../sdk/typescript/core/dist/tools/access.js';
import { toolEntries } from '../../sdk/typescript/core/dist/tools/registry.js';
import { checkReads, isRead } from '../../sdk/typescript/core/dist/tools/reads.js';
import { observe } from '../../sdk/typescript/core/dist/utils/observe.js';
import { invalidCallIds } from '../../sdk/typescript/core/dist/loop/turn.js';

// Keep the Rust diagnostic available alongside the public turn event.
function rejectionReason(detail) {
  switch (detail) {
    case 'mixed_reply':
    case 'duplicate_call':
      return 'multiple_calls';
    case 'completed_read':
    case 'invalid_call':
      return 'invalid_arguments';
    default:
      return detail;
  }
}

function invalid(code) {
  throw Object.assign(Error(code), { code });
}

// Rust compiles the portable shape. The registered validator still runs once.
function bindOperations(definitions, journal) {
  const entries = { ...definitions };
  if (needsOwner(entries)) invalid('unsupported_tool');
  const operations = toolEntries(entries).map(({ name, operation }) => {
    // This standalone harness has no application context.
    const enabled = availabilityOf(entries[name]);
    if (enabled === false || typeof enabled === 'function') invalid('unsupported_tool');
    if (!operation || (!isRead(operation) && !(journal && resumable.has(operation)))) invalid('unsupported_tool');
    return [name, operation];
  });
  const tools = Object.fromEntries(operations);
  checkReads(Object.values(tools));
  return tools;
}

async function prepare(result, offered) {
  if (!result.calls?.length) return { rejection: result.rejection ?? 'empty_generation' };
  const tools = result.calls.map(call => offered.find(tool => tool.name === call.name));
  if (tools.some(tool => !tool)) return { rejection: 'unavailable' };
  if (tools.length > 1 && tools.some(tool => replyKind(tool))) return { rejection: 'mixed_reply' };
  if (invalidCallIds(result.calls.map(call => call.id)).size) return { rejection: 'invalid_call' };
  // Reuse the exact validated call for review and dispatch, including
  // provider IDs. Only normalized names and arguments cross into Rust.
  const pending = [];
  for (const [index, source] of result.calls.entries()) {
    const tool = tools[index];
    const call = dispatchCall(source, 'agent');
    if (!(await tool.validate(call))) return { rejection: 'invalid_call' };
    pending.push({ tool, call });
  }
  const first = pending[0];
  const reply = replyKind(first.tool);
  const proposal = reply
    ? { text: first.call.args.message, reply }
    : { calls: pending.map(({ call }) => ({ name: call.name, args: call.args })) };
  const lookup = approved =>
    'text' in approved ? first : pending.find(({ call }) => signature(call) === signature(approved));
  return { proposal, lookup };
}

function reviewInput(question, messages, request, tool, call) {
  const kind = replyKind(tool);
  const review = JSON.parse(request.rubric);
  const proposal = request.reviewAsAnswer ? { answer: request.review.text } : { calls: [structuredClone(call)] };
  const state = { question, messages, proposal, description: tool.description };
  if (!kind) Object.assign(state, reviewParameters(tool.parameters, call));
  return { state, questions: { review } };
}

/** @param {{ provider: Function, tools: object, instructions: string, limits?: object,
 * question: string, signal: AbortSignal, selected?: Function, onRejected?: Function,
 * steering?: object, prior?: string[][], routing?: unknown, journal?: object, budget?: object, onEvent?: Function }} options */
export async function direct({
  provider,
  tools: definitions,
  instructions,
  limits = {},
  question,
  signal,
  selected,
  onRejected,
  steering,
  prior = [],
  routing,
  budget,
  journal,
  onEvent,
}) {
  // Non-numbers and non-finite values can disappear or become null in JSON.
  const { maxSteps, maxTokens, maxParallelReads } = limits;
  if (
    (maxSteps !== undefined && !Number.isFinite(maxSteps)) ||
    (maxParallelReads !== undefined && !Number.isFinite(maxParallelReads)) ||
    (maxTokens !== undefined && !Number.isFinite(maxTokens))
  )
    invalid('invalid_limit');
  const { transport, jev } = provider(provider.models);
  const replies = replyTools().tools;
  const tools = bindOperations(definitions, journal);
  if (journal) {
    // Only an explicit null permits a new run. Reject lossy JSON before
    // choosing whether to reserve funds or recover an existing operation.
    const { operation, version, saved } = journal;
    if (
      typeof operation !== 'string' ||
      !operation.trim() ||
      typeof version !== 'string' ||
      !version.trim() ||
      ['claim', 'approve', 'authorize'].some(key => typeof journal[key] !== 'function') ||
      (budget && (typeof budget.scope !== 'string' || !budget.scope.trim())) ||
      (saved !== null && !record(saved)) ||
      steering
    )
      invalid('invalid_journal');
    journal = {
      operation,
      version,
      saved: JSON.parse(encode(saved)),
      authorize: journal.authorize.bind(journal),
      approve: journal.approve.bind(journal),
      claim: journal.claim.bind(journal),
    };
  }
  const recovery = journal && journal.saved !== null;
  const initial = journal && {
    operation: journal.operation,
    journal: { question, saved: journal.saved, budgetScope: budget?.scope },
  };
  const catalog = Object.values(tools).map(tool => {
    const { name, parameters } = tool;
    return isRead(tool)
      ? { name, kind: 'read', parameters: readParameters(parameters) }
      : {
          name,
          kind: 'action',
          parameters,
          contractVersion: journal.version,
          capabilities: { approval: true, preview: true },
        };
  });
  let turn;
  try {
    turn = Turn.configured(JSON.stringify({ maxSteps, maxTokens, maxParallelReads }), JSON.stringify(catalog));
  } catch (error) {
    if (error === 'invalid_limit') invalid(error);
    throw error;
  }
  if (selected || onEvent) turn.watch();
  let request;
  const id = budget && crypto.randomUUID();
  let grant, pendingCharge;
  const update = data => budget.update(account => JSON.parse(turn.budget(JSON.stringify({ account, id, ...data }))));
  function step(value, metadata) {
    const steer = request?.steerable && !metadata?.failure ? steering?.peek() : undefined;
    const input = JSON.stringify({ value, ...metadata, steer });
    pendingCharge = undefined;
    const next = JSON.parse(turn.step(input));
    for (const event of next.events ?? []) observe(onEvent, Object.freeze(event));
    return next;
  }
  function receipt({ tokens, cost, inputTokens, outputTokens, cachedInputTokens, usageStatus } = {}) {
    return {
      tokens: usageStatus === 'unknown' ? undefined : tokens,
      charge: { cost, inputTokens, outputTokens, cachedInputTokens },
    };
  }
  const evidence = [];
  let messages,
    pending,
    history = [];
  try {
    if (budget && !recovery && maxSteps !== 0) {
      const reservation = await update({ policy: budget.policy });
      if (!reservation.granted) {
        return {
          errorCode: 'budget_exceeded',
          finishReason: 'budget_exceeded',
          usage: { inputTokens: 0, outputTokens: 0, totalTokens: 0, cost: 0 },
        };
      }
      grant = { tokens: reservation.tokens, cost: reservation.cost };
    }
    signal.throwIfAborted();
    pendingCharge = {};
    if (recovery) routing = undefined;
    if (!turn.canClassify() && typeof routing === 'function') routing = undefined;
    const route = typeof routing === 'function' ? await routing(signal) : { value: routing ?? null };
    pendingCharge = typeof routing === 'function' ? receipt(route) : undefined;
    request = step(route.value, {
      ...initial,
      grant,
      ...pendingCharge,
      dialogue: prior.length ? { question, prior } : undefined,
      terminalInstructions: instructions ?? '',
    });
    for (;;) {
      signal.throwIfAborted();
      if (request.rejection) onRejected?.(rejectionReason(request.rejection), request.rejection);
      if (request.generate) {
        const g = request.generate;
        if (g.redirect) {
          question += '\n' + g.redirect;
          steering.ack(g.redirect);
          evidence.length = 0;
          pending = undefined;
        }
        if (g.prior)
          history = g.prior.flatMap(([user, assistant]) => [
            { role: 'user', content: user },
            { role: 'assistant', content: assistant },
          ]);
        if (g.delayMs) {
          await wait(g.delayMs, signal);
          signal.throwIfAborted();
        }
        const offered = [...(g.replies ? replies : []), ...g.tools.map(name => tools[name])].filter(
          tool => !g.required || tool.name === g.required,
        );
        messages = g.system.map(content => ({ role: 'system', content }));
        messages.push(...history);
        const input = [...messages, { role: 'user', content: question }];
        const message = data => ({ role: 'user', content: JSON.stringify(data) });
        if (evidence.length) {
          function visible(plan) {
            return Object.entries(plan).map(([index, replacement]) => {
              const row = evidence[index];
              return replacement === null ? row : { ...row, result: replacement };
            });
          }
          messages.push(message({ evidence: visible(g.view.review) }));
          input.push(message({ evidence: visible(g.view.generation) }));
        }
        if (g.rejectedArguments) {
          const rejected = message({ rejectedArguments: g.rejectedArguments });
          messages.push(rejected);
          input.push(rejected);
        }
        // A selection is tentative. Do not expose partial arguments or answer text.
        const id = request.events?.at(-1)?.stepId;
        let open = true;
        const announce =
          selected &&
          (async name => {
            if (!open || signal.aborted || typeof name !== 'string') return;
            const event = turn.selection(id, name);
            if (!event) return;
            observe(onEvent, Object.freeze(JSON.parse(event)));
            if (!signal.aborted) await selected(name);
          });
        pendingCharge = {};
        let result;
        try {
          result = await transport(
            {
              input,
              tools: offered,
              model: provider.models[g.tier],
              required: g.required ?? undefined,
              maxParallelReads: g.maxParallelReads,
              signal,
            },
            announce,
          );
        } finally {
          open = false; // Late callbacks must never cross a freed Wasm handle.
        }
        pendingCharge = receipt(result);
        signal.throwIfAborted();
        if (result.status === 'unavailable') {
          request = step(null, {
            ...pendingCharge,
            failure: {
              reason: result.reason,
              status: result.statusCode,
              code: result.code,
              retryAfterMs: result.retryAfterMs,
              replaySafe: true,
            },
          });
          continue;
        }
        pending = await prepare(result, offered);
        signal.throwIfAborted();
        request = step(pending.proposal ?? null, { ...pendingCharge, rejection: pending.rejection });
      } else if (request.review) {
        const { tool, call } = pending.lookup(request.review);
        const input = reviewInput(question, messages, request, tool, call);
        pendingCharge = {};
        const result = await jev(input, signal);
        pendingCharge = receipt(result);
        signal.throwIfAborted();
        const verdict = readChoice(result?.answers, 'review', input.questions.review)?.choice;
        if (!verdict) invalid('invalid_review');
        request = step(verdict, pendingCharge);
      } else if (request.preview || request.reconcile) {
        request = await workerAction(request, tools, pending, journal, signal, step);
      } else if (request.execute) {
        const reads = request.execute.map(pending.lookup);
        trackParallelReads(reads.map(({ call }) => call));
        const rows = await Promise.all(
          reads.map(async ({ tool, call }) => {
            signal.throwIfAborted();
            return {
              name: call.name,
              args: call.args,
              result: await tool.read(call, { abortSignal: signal }),
            };
          }),
        );
        signal.throwIfAborted();
        evidence.push(...rows);
        const results = rows.map(row => row.result);
        request = step(results, { resultBytes: results.map(jsonBytes) });
      } else {
        return {
          text: request.complete,
          errorCode: request.errorCode ?? request.stop,
          finishReason: request.stop ?? 'completed',
          usage: request.usage,
          ...(request.pending && { pending: request.pending }),
        };
      }
    }
  } catch (error) {
    for (const event of JSON.parse(turn.finish(signal.aborted))) observe(onEvent, Object.freeze(event));
    throw error;
  } finally {
    try {
      if (grant) await update({ pending: pendingCharge });
    } finally {
      turn.free();
    }
  }
}
