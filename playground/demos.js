import { tools as shared, context } from './shared.js';
import { tools as walkthrough } from './walkthrough.js';
import { tools as restaurant } from './tables.js';
import { tools as inventory } from './stock.js';
import { partySize } from './guests.js';

const checkStock = { wrongSku: 'blue' };
const walkthroughSteps = {
  'Check red': checkStock,
  'Use six': { needsStock: true, response: 'Six bottles would remain.' },
  Cases: { reasoning: true, response: 'Two cases of six cover the order.' },
  Reserve: { name: 'reserve' },
  Budget: { exhausted: true },
};

export function demoSession(demo, provider, run) {
  if (provider && demo.source === 'walkthrough') throw Error('Scripted walkthrough only');
  let stockAnswer;
  return {
    /** @returns {Promise<import('./src/trace').Trace | null>} */
    async ask(question) {
      if (provider) return run(question, {});
      const call = demo.parse(question);
      if (!call || (call.needsStock && !stockAnswer)) return null;
      const trace = await run(question, call.needsStock ? { ...call, stockAnswer } : call);
      if (call.name === 'stock' && trace.result?.count !== undefined && trace.finishReason === 'completed')
        stockAnswer = trace.answer;
      return trace;
    },
  };
}

export const demos = {
  restaurant: {
    tools: restaurant,
    source: 'tables',
    question: 'A table for four tonight?',
    placeholder: 'Ask for a table for 4…',
    prompt: 'How many guests are joining us tonight?',
    hint: 'This demo only checks availability tonight. Try “4 guests”.',
    suggestions: ['2 guests', '5 guests', '8 guests'],
    icon: 'guests',
    parse(text) {
      const guests = partySize(text);
      return guests ? { name: this.source, args: { guests } } : null;
    },
    answer({ guests }, times) {
      return times.length
        ? 'For a party of ' + guests + ', we have tables available at ' + times.join(' or ') + ' tonight.'
        : 'No tables are available for ' + guests + ' tonight.';
    },
  },
  inventory: {
    tools: inventory,
    source: 'stock',
    question: 'How many bottles of red?',
    placeholder: 'Check red, blue or another SKU…',
    prompt: 'Which wine should I check?',
    hint: 'Try “red”, “blue” or “rosé” to check stock.',
    suggestions: ['Red', 'Blue', 'Rosé'],
    icon: 'wine',
    parse(text) {
      const match = /^(?:how many bottles of |check )?([a-z0-9é_-]+)(?: wine)?[?？.!]?$/i.exec(text.trim());
      return match && { name: this.source, args: { sku: match[1].toLowerCase().replace('é', 'e') } };
    },
    answer({ sku }, { count }) {
      const wine = sku === 'rose' ? 'rosé' : sku;
      return count ? 'There are ' + count + ' bottles of ' + wine + ' in stock.' : 'The ' + wine + ' is out of stock.';
    },
  },
  shared: {
    tools: shared,
    context,
    source: 'shared',
    question: 'Stock red',
    placeholder: 'Stock or shortage by SKU…',
    prompt: 'Check stock or the number missing from 20.',
    hint: 'Try “Stock red” or “Shortage blue”.',
    suggestions: ['Stock red', 'Shortage red', 'Shortage blue'],
    icon: 'wine',
    parse(text) {
      const m = /^(?:(stock|shortage) )?([a-z0-9_-]+)$/i.exec(text.trim());
      return m && { name: m[1]?.toLowerCase() ?? 'stock', args: { sku: m[2].toLowerCase() } };
    },
    answer(_, result) {
      return (
        result.sku +
        ('missing' in result ? ': ' + result.missing + ' more needed.' : ': ' + result.count + ' in stock.')
      );
    },
  },
  walkthrough: {
    tools: walkthrough,
    source: 'walkthrough',
    question: 'How many red bottles are in stock?',
    placeholder: 'Choose a step above…',
    prompt: 'Start with Check red to see the Reviewer correct a wrong SKU.',
    hint: 'Start with Check red, then choose Use six, Cases, Reserve or Budget.',
    suggestions: Object.keys(walkthroughSteps),
    icon: 'wine',
    parse(text) {
      const step =
        text === this.question ? checkStock : Object.hasOwn(walkthroughSteps, text) && walkthroughSteps[text];
      return step ? { name: 'stock', args: { sku: 'red' }, ...step } : null;
    },
    answer(_, result) {
      return result.count + ' red bottles in stock.';
    },
  },
};

export function demoFor(id, language) {
  const demo = demos[id];
  if (id !== 'walkthrough' || language !== 'ts') return demo;
  return {
    ...demo,
    suggestions: demo.suggestions.flatMap(step => (step === 'Reserve' ? ['Preview', step] : [step])),
    parse(text) {
      return text === 'Preview' ? { name: 'preview_reserve', args: { sku: 'red' } } : demo.parse(text);
    },
    answer(args, result) {
      return result.changes
        ? 'Reserving one would leave ' + result.changes.available.after + ' bottles. Nothing was saved.'
        : demo.answer(args, result);
    },
  };
}
