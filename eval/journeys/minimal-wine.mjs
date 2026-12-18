// Isolate tool selection from mistakes in earlier turns and final wording.
import { spawnSync } from 'node:child_process';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { bindTools } from '@agent-inside/core/tools';
import { inventory, questions, answers, sources } from './wine.mjs';

const tools = bindTools(inventory()).map(({ name, description, parameters }) => ({
  name,
  description,
  inputSchema: parameters,
}));
const variant = process.argv[2] ?? 'base';
if (!['base', 'schema', 'history', 'both', 'description', 'choice', 'combined'].includes(variant))
  throw Error('Unknown variant');
if (variant === 'schema' || variant === 'both')
  tools.find(t => t.name === 'stock').inputSchema.properties.sku.description =
    'Omit for a list. Specify only for a single wine.';
if (variant === 'description' || variant === 'combined')
  tools.find(t => t.name === 'stock').description =
    'List red wines with {}. Check current remaining bottles with {sku}.';
let instructions;
if (variant === 'choice' || variant === 'combined')
  instructions = 'Choose none when the dialogue already contains the requested past answer.';
if (variant === 'history' || variant === 'both')
  instructions = 'Use history for previously reported facts. Check current facts with tools.';
const dialogue = [];
const prompts = questions.map((question, i) => {
  dialogue.push({ role: 'user', content: question });
  const prompt = JSON.stringify({ instructions, tools, dialogue });
  dialogue.push({ role: 'assistant', content: answers[i] });
  return prompt;
});
const adapter = fileURLToPath(new URL('local-choice.swift', import.meta.url));
const answer = process.argv.includes('--answer');
const result = spawnSync('swift', answer ? [adapter, '--answer'] : [adapter], {
  input: prompts.join('\n') + '\n',
  encoding: 'utf8',
});
if (result.status !== 0) throw result.error ?? Error(result.stderr);
const rows = result.stdout
  .trim()
  .split('\n')
  .map(line => JSON.parse(line));
if (rows.length !== prompts.length) throw Error('Incomplete model responses');
for (const [i, row] of rows.entries()) {
  let args;
  try {
    args = JSON.parse(row.arguments);
  } catch {
    /* Invalid JSON fails argument grading. */
  }
  const selection = row.name === (sources[i] ?? 'none');
  const ok = selection && isDeepStrictEqual(args, i && sources[i] ? { sku: 'R42' } : {});
  console.log(
    JSON.stringify({
      variant,
      answer,
      question: questions[i],
      ...row,
      selection,
      ok,
      bytes: Buffer.byteLength(prompts[i]),
    }),
  );
}
