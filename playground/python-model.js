import { generateText, jsonSchema } from 'ai';
import { limits } from './run.js';

// Python owns the conversation, rubric, tool execution and limits. The browser
// retains the provider credentials and returns only proposals and verdicts.
export async function infer(provider, input) {
  const { state, rubric, tools, tier, question, history, system } = JSON.parse(input);
  const signal = AbortSignal.timeout(limits.timeoutMs);
  if (rubric) {
    const result = await provider.jev({ state: { ...state, tools }, questions: { review: rubric } }, signal);
    const answer = result?.answers?.review;
    if (answer?.type !== 'choice' || !Object.hasOwn(rubric.criteria, answer.choice)) throw Error('Review unavailable');
    return JSON.stringify({ value: answer.choice, tokens: result.tokens ?? null });
  }
  const messages = [];
  const evidence = [];
  for (const [i, row] of history.entries()) {
    if (row.user !== undefined)
      messages.push({ role: 'user', content: row.user }, { role: 'assistant', content: row.assistant });
    if (row.results) evidence.push({ calls: history[i - 1].proposal.calls, results: row.results });
  }
  messages.push({ role: 'user', content: question });
  if (evidence.length) messages.push({ role: 'user', content: JSON.stringify({ evidence }) });
  const result = await generateText({
    model: provider.model(provider.models[tier] ?? provider.models.routine),
    system,
    messages,
    tools: Object.fromEntries(
      tools.map(tool => [
        tool.name,
        {
          description: tool.description,
          inputSchema: jsonSchema(tool.inputSchema),
        },
      ]),
    ),
    abortSignal: signal,
    maxRetries: 0,
    maxOutputTokens: limits.maxOutputTokens,
  });
  const calls = result.toolCalls.map(call => ({ name: call.toolName, args: call.input }));
  return JSON.stringify({
    value: calls.length ? { calls } : { text: result.text },
    tokens: result.usage.totalTokens ?? null,
  });
}
