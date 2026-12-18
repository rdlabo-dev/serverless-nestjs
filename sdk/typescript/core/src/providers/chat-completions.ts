import { rejectBatch } from './inference.js';
import type { StructuredTransport } from './contract.js';
import { failureUsage, providerFailure } from './failure.js';

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function argumentsOf(value: unknown) {
  if (typeof value !== 'string') throw new Error('Expected JSON arguments');
  const args = JSON.parse(value);
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('Expected object arguments');
  return args as Record<string, unknown>;
}

// The direct runtime uses terminal functions even for text replies.
export function chatCompletions({
  baseURL,
  apiKey,
  model,
  reviewer = model,
}: {
  baseURL: string;
  apiKey: string;
  model: string;
  reviewer?: string;
}) {
  const url = new URL(baseURL);
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !apiKey.trim() ||
    !model.trim() ||
    !reviewer.trim()
  )
    throw new TypeError('Expected a Chat Completions base URL, API key and model');
  url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions';

  const generate: StructuredTransport = async (
    { model, input, tools, required, signal, maxOutputTokens, maxParallelReads = 1 },
    selected,
  ) => {
    signal?.throwIfAborted();
    let body: Record<string, unknown>;
    try {
      const response = await fetch(url, {
        method: 'POST',
        redirect: 'error',
        signal,
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + apiKey },
        body: JSON.stringify({
          model,
          messages: input,
          tools: tools.map(({ name, description, parameters, strict }) => ({
            type: 'function',
            function: { name, description, parameters, strict },
          })),
          tool_choice: required ? { type: 'function', function: { name: required } } : 'required',
          parallel_tool_calls: maxParallelReads > 1,
          max_completion_tokens: maxOutputTokens,
        }),
      });
      signal?.throwIfAborted();
      body = object(await response.json().catch(() => null));
      signal?.throwIfAborted();
      if (!response.ok || body.error) {
        return (
          providerFailure({ ...body, status: response.status, headers: response.headers }) ?? {
            status: 'unavailable',
            reason: 'unavailable',
            ...failureUsage(body),
          }
        );
      }
    } catch (error) {
      signal?.throwIfAborted();
      return providerFailure(error) ?? { status: 'unavailable', reason: 'unavailable', ...failureUsage(error) };
    }
    const usage = failureUsage(body);
    const choice = object(Array.isArray(body.choices) && body.choices.length === 1 && body.choices[0]);
    const raw = object(choice.message).tool_calls;
    if (choice.finish_reason !== 'tool_calls' || !Array.isArray(raw) || !raw.length)
      return { status: 'unavailable', reason: 'invalid_response', ...usage };
    const reject = (rejection: 'multiple_calls' | 'invalid_arguments') =>
      rejectBatch(
        { status: 'calls', ...usage, calls: [], rejection },
        raw.map(item => object(object(item).function)),
      );
    if (raw.length > maxParallelReads) return reject('multiple_calls');
    try {
      const calls = raw.map(item => {
        const { type, id, function: fn } = object(item);
        const { name, arguments: args } = object(fn);
        if (
          type !== 'function' ||
          typeof id !== 'string' ||
          !id ||
          typeof name !== 'string' ||
          (required && required !== name) ||
          !tools.some(tool => tool.name === name)
        )
          throw new Error('Unexpected call');
        return { id, name, args: argumentsOf(args) };
      });
      if (new Set(calls.map(call => call.id)).size !== calls.length) throw new Error('Duplicate call');
      for (const call of calls) await selected?.(call.name).catch(() => undefined);
      return { status: 'calls', ...usage, calls };
    } catch {
      return reject('invalid_arguments');
    }
  };

  return generate;
}
