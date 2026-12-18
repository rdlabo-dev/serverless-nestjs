import { partySize } from './guests.js';
import { run } from './run.js';

const $ = selector => document.querySelector(selector);
const paths = {
  chat: 'M5 4H19Q21 4 21 6V16Q21 18 19 18H9L3 22V6Q3 4 5 4Z M8 9H16M8 13H13',
  inspect: 'M8 5H5V19H8 M16 5H19V19H16 M9 12H15M12 9V15',
  copy: 'M9 9H20V21H9Z M5 15H3V3H14V5',
  reset: 'M5 5V10H10 M5 10A8 8 0 1 1 5 16',
  send: 'M12 20V4M5 11L12 4L19 11',
  check: 'M4 12L10 18L20 6',
};
function icon(name) {
  return '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + paths[name] + '"/></svg>';
}
for (const item of document.querySelectorAll('[data-icon]')) item.innerHTML = icon(item.dataset.icon);
$('#reset').innerHTML = icon('reset');
$('form button').innerHTML = icon('send');
for (const button of document.querySelectorAll('[data-copy]')) {
  button.innerHTML = icon('copy');
  button.onclick = async () => {
    const el = $('#' + button.dataset.copy);
    try {
      await navigator.clipboard.writeText(el.textContent);
      button.innerHTML = icon('check');
      setTimeout(() => button.innerHTML = icon('copy'), 1200);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
    }
  };
}

function add(parent, tag, cls, text) {
  const el = document.createElement(tag);
  el.className = cls;
  el.textContent = text;
  parent.append(el);
  return el;
}
function paint(target, source) {
  target.replaceChildren();
  const pattern = /('[^']*'|"(?:\\.|[^"\\])*"(?=\s*:)|"(?:\\.|[^"\\])*"|\b(?:import|from|const|export|return|if)\b|\b\d+\b|\b\w+(?=\()|ToolKind|Read)/g;
  const lines = source.trimEnd().split('\n');
  lines.forEach((line, i) => {
    const row = add(target, 'span', 'line', '');
    line.split(pattern).forEach((token, index) => {
      if (index % 2 === 0) row.append(token);
      else add(row, 'span', /^['"]/.test(token) ? 'string' : /^(import|from|const|export|return|if)$/.test(token) ? 'keyword' : 'fn', token);
    });
    if (i < lines.length - 1) row.append('\n');
  });
}
paint($('#source'), TABLE_SOURCE);
let tab = 'Model';
let latest;
function inspect() {
  const content = latest && {
    Model: latest.model,
    Reviewer: latest.reviews.map(r => ({ mockDecision: 'accept', ...r })),
    MCP: { 'tools/list': latest.list, 'tools/call': latest.call },
  }[tab];
  paint($('#data'), content ? JSON.stringify(content, null, 2) : 'Run a lookup to inspect the request.');
  $('#data').scrollTo(0, 0);
}
for (const button of document.querySelectorAll('nav button')) button.onclick = () => {
  $('nav [aria-pressed=true]').setAttribute('aria-pressed', 'false');
  button.setAttribute('aria-pressed', 'true');
  tab = button.textContent;
  inspect();
};

const log = $('#log');
const input = $('input');
function reply(text) {
  const row = add(log, 'div', 'reply', '');
  const label = add(row, 'strong', '', 'Agent Inside');
  label.prepend($('.logo').cloneNode(true));
  add(row, 'div', '', text);
}
async function ask(value) {
  const count = partySize(value);
  add(log, 'div', 'user', value);
  input.value = '';
  latest = null;
  inspect();
  if (!count) {
    reply('This demo only checks availability tonight. Try “4 guests”.');
  } else {
    const controls = document.querySelectorAll('#reset, .compose button, input');
    controls.forEach(el => el.disabled = true);
    try {
      latest = await run(count, value);
      const details = add(log, 'details', '', '');
      const summary = add(details, 'summary', '', '');
      add(summary, 'span', 'call', 'tables');
      add(summary, 'code', '', '({ guests: ' + count + ' })');
      add(summary, 'i', '', '');
      add(details, 'pre', '', JSON.stringify({ chat: latest.result, mcp: latest.call.structuredContent }, null, 2));
      reply(latest.answer);
      inspect();
    } catch (error) {
      reply('Lookup failed. ' + error.message);
    } finally {
      controls.forEach(el => el.disabled = false);
    }
  }
  log.scrollTop = log.scrollHeight;
}
$('form').onsubmit = event => {
  event.preventDefault();
  if (input.value.trim()) ask(input.value.trim());
};
for (const button of document.querySelectorAll('#suggestions button')) button.onclick = () => ask('A table for ' + button.textContent + ' tonight?');
$('#reset').onclick = () => {
  log.replaceChildren();
  latest = null;
  inspect();
  input.value = '';
  reply('How many guests are joining us tonight?');
  input.focus();
};
ask('A table for four tonight?');
