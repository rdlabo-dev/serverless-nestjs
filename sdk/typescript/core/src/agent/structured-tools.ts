import { omittedReads, orderReads, readLinks } from '../tools/read-candidates.js';
import { descriptionOf } from '../tools/contract.js';
import { currentFacts, omittedOutputs } from '../context/page-evidence.js';
import { precedingReads } from '../loop/parallel.js';
import { compactResult, compressible } from '../context/live-evidence.js';
import type { decisions } from '../loop/decisions.js';
import { repairs } from '../loop/repair.js';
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

  let reviewReads: StructuredPlan<Context, Reply>['tools'] = [];
  const successfulSteps = new Set<number>();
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
    const rejected = repair?.reason === 'arguments' ? repair.call : undefined;
    const revision = repair?.reason === 'retry' ? repair.call?.name : undefined;
    const replyRevision = revision === ReplyTool.Ask || revision === ReplyTool.Blocker ? revision : undefined;
    const metadata = routing();
    const prepared = prepare(step - successfulSteps.size, metadata);
    let { tools, required } = prepared;
    reviewReads = tools.filter(t => lookup in t);
    if (catalog && !repair && required && required === metadata.read)
      progress.selectRead(required);
    const input = [...prepared.input];
    const facts = options.observation.journal?.restored;
    const combined = currentFacts(facts?.length ? [...facts, ...evidence] : evidence);
    const unrestricted = !required && !repair && progress.selection.all && !facts?.length &&
      tools.every(t => lookup in t || replyKind(t)) &&
      !options.observation.control?.instructions.length;
    if (!step && unrestricted)
      tools = orderReads(progress.core, reviewReads, options.observation.visibleFields, tools, t => t.name);
    if (combined.length) {
      const omitted = omittedOutputs(combined, (fact) => fact.result, outputBytes);
      const visible = combined.map((fact) => (omitted.has(fact) ? { ...fact, result: omitted.get(fact) } : fact));
      if (unrestricted) {
        const omit = omittedReads(progress.core, reviewReads, visible);
        if (omit) tools = tools.filter(t => !omit.has(t.name));
      }
      function render(rows: typeof visible, start = 0): { role: string; content: string } {
        return compressible(
          { role: 'user', content: JSON.stringify({ evidence: rows }) },
          () => {
            for (let i = start; i < rows.length; i++) {
              const fact = rows[i]!;
              const result = compactResult(fact.result, false, progress.core);
              if (!result) continue;
              const next = rows.slice();
              next[i] = { ...fact, result };
              return render(next, i + 1);
            }
          },
          () => ({
            role: 'user',
            content: JSON.stringify({
              evidence: visible.map((f) => ({ ...f, result: compactResult(f.result, true, progress.core) ?? f.result })),
            }),
          }),
        );
      }
      input.push(render(visible));
    }
    if (rejected) input.push({ role: 'user', content: JSON.stringify({ rejectedArguments: rejected.args }) });
    if (progress.readFeedback) input.unshift({ role: 'system', content: progress.readFeedback });
    if (correction) input.unshift({ role: 'system', content: repairs[correction] });
    const available = catalog ?? tools;
    const reply = correction === 'clarify' ? ReplyTool.Ask : correction === 'blocked' ? ReplyTool.Blocker : undefined;
    const selection = progress.selection;
    const lookupOnly = selection.reads && !selection.replies;
    if (lookupOnly) required = undefined;
    if (!selection.all) {
      tools = (lookupOnly ? available : tools).filter(tool =>
        (selection.reads && (lookup in tool || (lookupOnly && plan?.isRead(tool)))) ||
        (selection.replies && replyKind(tool) !== undefined),
      );
    }
    const target = selection.required ?? (selection.replies ? reply ?? replyRevision : undefined);
    if (target) {
      const allowed =
        available.find((t) => t.name === target && (selection.required !== undefined || replyKind(t) !== undefined)) ??
        (reply || replyRevision ? plan?.replyForRead(target, required) : undefined);
      if (allowed) {
        tools = [allowed];
        required = target;
      } else {
        tools = [];
        required = undefined;
      }
    }

    const visible = new Set(tools.map(tool => tool.name));
    const messages = withMemory(input);
    if (tools.some(isBuiltinReply)) messages.unshift({ role: 'system', content: languageInstructions });
    return {
      tools: tools.map((tool) =>
        options.observation.instrument(
          {
            ...tool,
            description: descriptionOf(tool)?.(visible, options.observation.requireApproval) ?? tool.description,
            terminal: !(lookup in tool),
            reviewKind: replyKind(tool),
            validate: tool.validate?.bind(tool),
            async execute(call: Parameters<typeof tool.execute>[0], ctx: Context & AnswerStep) {
              if (lookup in tool) {
                const result = await tool.execute(call, ctx);
                if (result === undefined) return undefined;
                const before = precedingReads(call);
                if (before) await before();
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
    const accepted = await review(
      checked, queryInput.input, tool?.reviewKind, tool?.description,
      tool && lookup in tool
        ? { parameters: tool.parameters, links: readLinks(progress.core, reviewReads, tool.name) } : undefined,
      name => {
        if (!plan?.replyForRead(ReplyTool.Ask, name)) return false;
        plan.reconsiderRead(name);
        return true;
      },
    );
    const reason = progress.repair?.reason;
    if ((reason === 'retry' || reason === 'lookup') && queryInput.required === routing().read)
      plan?.reconsiderRead(queryInput.required);
    return accepted;
  }
  return { query, review: reviewProposal };
}
