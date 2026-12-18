import { tools as shared, auth } from './shared.js';
import { tools as walkthrough } from './walkthrough.js';
import { tools as restaurant } from './tables.js';
import { tools as inventory } from './stock.js';
import { partySize } from './guests.js';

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
    auth,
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
    suggestions: ['Check red', 'Use six', 'Cases', 'Reserve', 'Budget'],
    icon: 'wine',
    parse(text) {
      if (!this.suggestions.includes(text) && text !== this.question) return null;
      return { name: text === 'Reserve' ? 'reserve' : 'stock', args: { sku: 'red' } };
    },
    answer(_, result) {
      return result.count + ' red bottles in stock.';
    },
  },
};
