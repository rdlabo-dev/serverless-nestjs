import assert from 'node:assert/strict';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

async function playground(t) {
  const browser = await chromium.launch({ channel: 'chrome' });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(5000);
  const unexpected = [];
  page.on('pageerror', error => unexpected.push(error.message));
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === 'https://playground.test' && route.request().method() === 'GET')
      return route.fulfill({ path: 'dist' + (url.pathname === '/' ? '/index.html' : url.pathname) });
    unexpected.push(url.origin);
    return route.abort();
  });
  t.after(() => assert.deepEqual(unexpected, []));
  await page.goto('https://playground.test/');
  await page
    .getByText(/7 pm or 8 pm/)
    .first()
    .waitFor();
  return page;
}

test('switching views preserves the draft and history and starts a new mock demo only on return', async t => {
  const page = await playground(t);
  const draft = page.getByLabel('Message', { exact: true });
  const log = page.getByRole('log');
  await page.getByText('5 guests', { exact: true }).click();
  await page.getByText('Run 2', { exact: true }).waitFor();
  const conversation = await log.innerText();
  await draft.fill('six');
  await page.getByText('MCP', { exact: true }).click();
  await page.getByRole('article').waitFor();
  await page.getByText('Chat', { exact: true }).click();
  await draft.waitFor();
  assert.equal(await draft.inputValue(), 'six');
  assert.equal(await log.innerText(), conversation);
  await page.getByText('Run 2', { exact: true }).waitFor();
  await page.getByText('mcp.ts').click();
  await page.getByLabel('Demo', { exact: true }).click();
  await page.getByRole('option', { name: /inventory/i }).click();
  await page.getByRole('article').getByText('stock', { exact: true }).waitFor();
  assert.equal(await page.locator('.user').count(), 0);
  await page.getByText('agent.ts').click();
  await log.getByText(/12 bottles/).waitFor();
  assert.equal(await page.locator('.user').count(), 1);
});

test('MCP can show Walkthrough with a live provider without sending requests or losing the connection', async t => {
  const page = await playground(t);
  const model = page.getByLabel('Model', { exact: true });
  await model.click();
  await page.getByRole('option', { name: 'OpenRouter' }).click();
  await page.getByLabel('API key').fill('fixture');
  await page.getByText('Use OpenRouter').click();
  await page.getByText('MCP', { exact: true }).click();
  const demo = page.getByLabel('Demo', { exact: true });
  await demo.click();
  await page.getByRole('option', { name: /walkthrough/i }).click();
  await page.getByRole('article').getByText('reserve', { exact: true }).waitFor();
  await page.getByText('Chat', { exact: true }).click();
  await page
    .getByRole('log')
    .getByText(/12 red bottles/)
    .waitFor();
  await page.getByText(/Other demos use OpenRouter/).waitFor();
  await page.getByText('Reserve', { exact: true }).last().click();
  await page
    .getByRole('log')
    .getByText(/from 12 to 11 bottles.*Reserve one red bottle/)
    .waitFor();
  await page.getByText('Preview', { exact: true }).click();
  await page
    .getByRole('log')
    .getByText(/Reserving one would leave 11 bottles/)
    .waitFor();
  await demo.click();
  await page.getByRole('option', { name: /inventory/i }).click();
  await model.getByText('OpenRouter').waitFor();
  assert.equal(await page.locator('.user').count(), 0);
});

test('the packaged Python worker runs the restaurant and preview demos', async t => {
  const page = await playground(t);
  await page.getByLabel('Code language', { exact: true }).click();
  await page.getByRole('option', { name: 'Python' }).click();
  await page.getByText('agent.py', { exact: true }).waitFor();
  await page
    .getByRole('log')
    .getByText(/7 pm or 8 pm/)
    .waitFor({ timeout: 15000 });
  await page.getByText('5 guests', { exact: true }).click();
  await page.getByRole('log').getByText('8 pm', { exact: true }).waitFor();
  await page.getByLabel('Demo', { exact: true }).click();
  await page.getByRole('option', { name: /walkthrough/i }).click();
  await page
    .getByRole('log')
    .getByText(/12 red bottles/)
    .waitFor();
  await page.getByText('Preview', { exact: true }).click();
  await page
    .getByRole('log')
    .getByText(/11 bottles/)
    .waitFor();
  await page.getByText('Reserve', { exact: true }).last().click();
  await page
    .getByRole('log')
    .getByText(/from 12 to 11 bottles.*Reserve one red bottle/)
    .waitFor();
});
