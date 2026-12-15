import { currentFacts } from '../context/page-evidence.js';
import { precedingReads } from '../loop/parallel.js';
import { compactResult, compressible } from '../context/live-evidence.js';
import type { decisions } from '../loop/decisions.js';
import { repairs } from '../loop/repair.js';
import { omittedOutputs } from '../context/outputs.js';
import { lookup, observations, type Observer } from '../tools/reads.js';
import { ReplyTool, replyKind, languageInstructions, isBuiltinReply } from '../tools/replies.js';
import { Evidence } from '../tools/evidence.js';
import type { AnswerStep, preparePlan, StructuredPlan } from './structured-plan.js';
import type { StructuredQuery } from '../loop/structured-inference.js';

// The active selection, evidence and repair requests belong to one turn.
// Only registered lookups can supply facts for a subsequent step.
export function structuredTools<Context extends object, Reply>(options: {
  observation: import('../conversation/observation.js').Observation;
  registered?: StructuredPlan<Context, Reply>['tools'];
  prepare(
    attempt: number,
    metadata: Record<string, string | undefined>,
  ): Omit<StructuredQuery, 'tools'> & { tools: StructuredPlan<Context, Reply>['tools'] };
  plan?: ReturnType<typeof preparePlan<Context, Reply>>;
  metadata?: Record<string, string | undefined>;
  progress: ReturnType<typeof decisions>['progress'];
  review: ReturnType<typeof decisions>['review'];
  withMemory(input: unknown[]): unknown[];
  outputBytes: number;
  signal?: AbortSignal;
}) {
  const { registered, prepare, plan, progress, review, withMemory, outputBytes, signal } = options;
  const catalog = registered?.some((t) => lookup in t) ? registered : undefined;
  const evidence: { name: string; args: unknown; result: unknown }[] = [];

  const successfulSteps = new Set<number>();
  let readOnly = !!catalog && !!options.metadata?.read && options.metadata.read !== 'other';
  // An initial read hint is stale once we restore evidence or accept a correction.
  function routing() {
    if (options.observation.control?.instructions.length) return { read: 'other' };
    if (successfulSteps.size || options.observation.journal?.restored.length) return { ...options.metadata, read: 'other' };
    return options.metadata ?? {};
  }
  function query(step: number) {
    if (progress.stopped) return { tools: [], input: [], required: undefined };
    const repair = progress.repair;
    const correction = repair?.reason;
    const rejected = repair?.target === 'same' ? repair.call : undefined;
    const revision = repair?.target === 'revise' ? repair.call?.name : undefined;
    const replyRevision = revision === ReplyTool.Ask || revision === ReplyTool.Blocker ? revision : undefined;
    const metadata = routing();
    const prepared = prepare(step - successfulSteps.size, metadata);
    let { tools, required } = prepared;
    // A successful follow-up clears the repair verdict, but must not reopen actions.
    if (progress.revisingAnswer) readOnly = true;
    if (successfulSteps.size && readOnly) {
      tools = tools.filter((tool) => lookup in tool || replyKind(tool) !== undefined);
    }
    const input = [...prepared.input];
    const facts = options.observation.journal?.evidence();
    const combined = currentFacts(facts?.length ? [...facts, ...evidence] : evidence);
    if (combined.length) {
      const omitted = omittedOutputs(combined, (fact) => fact.result, outputBytes);
      const visible = combined.map((fact) => (omitted.has(fact) ? { ...fact, result: omitted.get(fact) } : fact));
      function render(rows: typeof visible, start = 0): { role: string; content: string } {
        return compressible(
          { role: 'user', content: JSON.stringify({ evidence: rows }) },
          () => {
            for (let i = start; i < rows.length; i++) {
              const fact = rows[i]!;
              const result = compactResult(fact.result);
              if (!result) continue;
              const next = rows.slice();
              next[i] = { ...fact, result };
              return render(next, i + 1);
            }
          },
          () => ({
            role: 'user',
            content: JSON.stringify({
              evidence: visible.map((f) => ({ ...f, result: compactResult(f.result, true) ?? f.result })),
            }),
          }),
        );
      }
      input.push(render(visible));
    }
    if (rejected) input.push({ role: 'user', content: JSON.stringify({ rejectedArguments: rejected.args }) });
    if (correction) input.unshift({ role: 'system', content: repairs[correction] });
    const available = catalog ?? tools;
    const reply = correction === 'clarify' ? ReplyTool.Ask : correction === 'blocked' ? ReplyTool.Blocker : undefined;
    const scope = progress.repairScope(() => available.filter((tool) => lookup in tool || plan?.isRead(tool)), reply);
    let target: string | undefined = replyRevision;
    if (scope && 'tools' in scope) {
      tools = scope.tools;
      required = undefined;
    } else if (scope) {
      target = scope.required;
    } else if (catalog && evidence.length && correction && !progress.revisingAnswer) {
      target ??= ReplyTool.Answer;
    }
    if (target) {
      const allowed =
        available.find((t) => t.name === target && (rejected?.name === target || replyKind(t) !== undefined)) ??
        (repair?.target === 'reply' || replyRevision ? plan?.replyForRead(target, required) : undefined);
      if (allowed) {
        tools = [allowed];
        required = target;
      } else {
        tools = [];
        required = undefined;
      }
    }
    // A repair can switch a read-only route to a built-in reply.

    const messages = withMemory(input);
    if (tools.some(isBuiltinReply)) messages.unshift({ role: 'system', content: languageInstructions });
    return {
      tools: tools.map((tool) =>
        options.observation.instrument(
          {
            ...tool,
            terminal: !(lookup in tool),
            reviewKind: replyKind(tool),
            async validate(call: Parameters<typeof tool.execute>[0]) {
              if ((await tool.validate?.(call)) === false) return false;
              return !progress.completed(call);
            },
            async execute(call: Parameters<typeof tool.execute>[0], ctx: Context & AnswerStep) {
              if (lookup in tool) {
                const result = await tool.execute(call, ctx);
                if (result === undefined) return undefined;
                const before = precedingReads(call);
                if (before) await before;
                const fact = { name: call.name, args: call.args, result };
                evidence.push(fact);
                (ctx as Observer)[observations]?.push(fact);
                return result;
              }
              const value = await tool.execute(call, ctx);
              if (!(value instanceof Evidence)) return value;
              if (!plan) throw new TypeError('Evidence requires a declarative plan');
              if (signal?.aborted) return undefined;
              return value.resolve(ctx.answer);
            },
          },
          signal,
          lookup in tool
            ? (call) => {
                successfulSteps.add(step);
                plan?.readCompleted();
                progress.observed(call);
              }
            : undefined,
        ),
      ),
      input: messages,
      required,
    };
  }
  async function reviewProposal(proposal: Parameters<typeof review>[0], queryInput: ReturnType<typeof query>) {
    const call = 'calls' in proposal ? proposal.calls[0] : undefined;
    const checked =
      catalog && call?.name === ReplyTool.Answer && call.args && typeof call.args === 'object' && 'message' in call.args
        ? { answer: call.args.message }
        : proposal;
    const tool = queryInput.tools.find((tool) => tool.name === call?.name);
    // A repeated rejected read cannot run. If this plan supports a trusted
    // question, spend the remaining step on clarification only.
    if (
      call &&
      'calls' in proposal &&
      proposal.calls.length === 1 &&
      progress.repeated(call) &&
      plan?.replyForRead(ReplyTool.Ask, call.name)
    ) {
      plan.reconsiderRead(call.name);
      return progress.record('clarify', call);
    }
    const accepted = await review(checked, queryInput.input, tool?.reviewKind, tool?.description);
    const reason = progress.repair?.reason;
    if ((reason === 'retry' || reason === 'lookup') && queryInput.required === routing().read)
      plan?.reconsiderRead(queryInput.required);
    return accepted;
  }
  return { query, review: reviewProposal };
}
