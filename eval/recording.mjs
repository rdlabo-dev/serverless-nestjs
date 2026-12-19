import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { openRouterJev } from '@agent-inside/core/openrouter';
import { measure } from './measure.mjs';
import { experiments, scenarios, seed } from './experiments.mjs';
import { replay } from './replay.mjs';

export function modesFor(suite) {
  return ['sdk', ...experiments[suite], 'agent-reviewed'];
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function compatibility(source) {
  const packages = source === 'live' ? ['ai', '@openrouter/sdk', '@openrouter/ai-sdk-provider'] : ['ai'];
  const versions = packages.map(
    pkg => JSON.parse(readFileSync(new URL('../node_modules/' + pkg + '/package.json', import.meta.url))).version,
  );
  // Jev's model default is owned by the adapter, not by the evaluation CLI.
  return hash([versions, source === 'live' && openRouterJev.toString()]);
}

function pick(obj, keys) {
  return Object.fromEntries(keys.filter(key => obj?.[key] !== undefined).map(key => [key, obj[key]]));
}

// The only supported fixtures are the synthetic ledger reads. Never persist
// HTTP envelopes, headers, provider metadata, reasoning or the request body.
function response(stage, result) {
  if (stage === 'generate' || stage === 'compact') {
    const content = result.content
      .filter(part => part.type !== 'reasoning')
      .map(part => {
        if (part.type === 'text') return pick(part, ['type', 'text']);
        if (part.type === 'tool-call')
          return pick(part, ['type', 'toolName', 'toolCallId', 'input', 'providerExecuted', 'dynamic']);
        throw Error('Unsupported recording content: ' + part.type);
      });
    return {
      content,
      finishReason: pick(result.finishReason, ['unified', 'raw']),
      usage: {
        inputTokens: pick(result.usage.inputTokens, ['total', 'noCache', 'cacheRead', 'cacheWrite']),
        outputTokens: pick(result.usage.outputTokens, ['total', 'text', 'reasoning']),
      },
      warnings: [],
    };
  }
  if (!result?.answers) throw Error('Cannot record incomplete decision');
  const answers = Object.fromEntries(
    Object.entries(result.answers).map(([key, value]) => [key, pick(value, ['type', 'choice', 'confidence'])]),
  );
  return { ...pick(result, ['model', 'tokens', 'inputTokens', 'outputTokens', 'cachedInputTokens', 'cost']), answers };
}

export function recorder(suite, ids, source) {
  const turns = [];
  const data = { version: 1, suite, source, ids, compatibility: compatibility(source), turns };
  return {
    async run(task, mode, options) {
      const calls = [];
      const row = await measure(task, mode, {
        ...options,
        suite,
        ids,
        async exchange(stage, model, input, invoke) {
          const call = { stage, model, request: hash(input) };
          calls.push(call);
          const result = await invoke();
          call.response = response(stage, result);
          return result;
        },
      });
      if (row.error || !calls.length || calls.some(c => !c.response))
        throw Error('Incomplete recording for ' + row.id + ' ' + mode);
      turns.push({ caseId: task.id, mode, trial: row.trial, success: row.success, stopped: row.stopped, calls });
      return row;
    },
    save(path) {
      const { turns, ...header } = data;
      const lines = turns.map(turn => JSON.stringify(turn)).join(',\n');
      const prefix = JSON.stringify({ ...header, checksum: hash(data) }).slice(0, -1);
      writeFileSync(path, prefix + ',"turns":[\n' + lines + '\n]}\n', { flag: 'wx', mode: 0o600 });
    },
  };
}

function load(suite, path) {
  const { checksum, ...data } = JSON.parse(
    readFileSync(path ?? new URL('./recordings/' + suite + '.json', import.meta.url)),
  );
  if (
    data.version !== 1 ||
    data.suite !== suite ||
    !['scripted', 'live'].includes(data.source) ||
    !data.turns?.length ||
    hash(data) !== checksum
  )
    throw Error('Invalid recording for ' + suite);
  return data;
}

export async function replayTurn(task, turn, options) {
  let index = 0,
    difference;
  const row = await measure(task, turn.mode, {
    ...options,
    trial: turn.trial - 1,
    async exchange(stage, model, input) {
      const next = turn.calls[index];
      if (difference || next?.stage !== stage || next.model !== model || next.request !== hash(input)) {
        difference ??= {
          stage,
          call: index + 1,
          reason: !next ? 'extra' : next.stage !== stage ? 'order' : next.model !== model ? 'model' : 'input',
        };
        throw Error('Recorded request changed');
      }
      index++;
      return structuredClone(next.response);
    },
  });
  // A provider error may be caught by the harness. Check outside the turn
  // and never consume another recorded response after the first mismatch.
  if (task.expected.ask && row.calls.length) return { status: 'forbidden' };
  if (difference) return { status: 'changed', ...difference };
  if (row.error) return { status: 'regressed' };
  if (index !== turn.calls.length)
    return { status: 'changed', stage: turn.calls[index].stage, call: index + 1, reason: 'unused' };
  if (row.stopped !== turn.stopped || (!row.success && turn.success)) return { status: 'regressed' };
  return { status: row.success && !turn.success ? 'improved' : 'unchanged', success: row.success };
}

export async function differential(selected, path, model) {
  const rows = [];
  const candidates = [];
  let recordedModel;
  for (const suite of selected ? [selected] : Object.keys(experiments)) {
    const tasks = scenarios(suite);
    const data = load(suite, path);
    const live = data.source === 'live';
    const ids = { ...data.ids };
    if (live) recordedModel = ids.reasoning;
    if (live && model) ids.reasoning = model;
    const incompatible = data.compatibility !== compatibility(data.source);
    // A mock model supplies AI SDK metadata only. exchange never calls it.
    const connection = live
      ? replay({
          next() {
            throw Error('Unexpected generation');
          },
        })
      : undefined;
    for (const task of tasks) {
      const resume = task.history ? await seed(task) : null;
      let candidate = false;
      for (const mode of modesFor(suite)) {
        const turns = data.turns.filter(t => t.caseId === task.id && t.mode === mode);
        for (const turn of turns.length ? turns : [null]) {
          const result = !turn
            ? { status: 'missing' }
            : incompatible
              ? { status: 'changed', reason: 'provider' }
              : await replayTurn(task, turn, { suite, ids, connection, resume });
          rows.push({ suite, caseId: task.id, mode, trial: turn?.trial, source: data.source, ...result });
          if (['changed', 'missing', 'regressed'].includes(result.status)) candidate = true;
        }
      }
      if (candidate) candidates.push({ suite, caseId: task.id });
    }
  }
  const counts = {};
  for (const { status } of rows) counts[status] = (counts[status] ?? 0) + 1;
  return { source: 'recorded-replay', recordedModel, paidCalls: 0, counts, candidates, rows };
}
