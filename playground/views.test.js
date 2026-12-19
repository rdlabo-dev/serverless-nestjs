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

test('resizing keeps the current turn and restores each split independently', async t => {
  const page = await playground(t);
  const code = page.locator('.source');
  const inspector = page.locator('.inspect');
  const columns = page.getByRole('separator', { name: 'Resize code' });
  const rows = page.getByRole('separator', { name: 'Resize chat and Inspector' });
  const draft = page.getByLabel('Message', { exact: true });
  const size = async () => [
    Math.round((await code.boundingBox()).width),
    Math.round((await inspector.boundingBox()).height),
  ];
  async function drag(handle, dx, dy) {
    const box = await handle.boundingBox();
    const x = box.x + box.width / 2;
    const y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 5 });
    await page.mouse.up();
  }
  const original = await size();
  await draft.fill('six');
  await rows.waitFor();
  await drag(rows, 0, -100);
  await drag(columns, -100, 0);
  const adjusted = await size();
  assert.ok(adjusted[0] < original[0] - 95 && adjusted[1] > original[1] + 95);
  await page.getByText('MCP', { exact: true }).click();
  await page.getByRole('article').waitFor();
  assert.deepEqual(await size(), adjusted);
  await page.getByLabel('Expand inspector').click();
  await rows.waitFor({ state: 'hidden' });
  await page.keyboard.press('Escape');
  await page.getByText('Chat', { exact: true }).click();
  assert.deepEqual(await size(), adjusted);
  assert.equal(await draft.inputValue(), 'six');
  assert.equal(await page.locator('.user').count(), 1);
  await page.setViewportSize({ width: 900, height: 720 });
  await rows.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1280, height: 720 });
  await rows.waitFor();
  assert.deepEqual(await size(), adjusted);
  await page.reload();
  await rows.waitFor();
  assert.deepEqual(await size(), adjusted);
  await rows.press('ArrowDown');
  await page.waitForFunction(h => globalThis.document.querySelector('.inspect').offsetHeight < h, adjusted[1]);
  assert.ok((await size())[1] < adjusted[1]);
  await rows.press('Enter');
  await page.waitForFunction(h => globalThis.document.querySelector('.inspect').offsetHeight === h, original[1]);
  assert.deepEqual(await size(), [adjusted[0], original[1]]);
  await columns.dblclick();
  assert.deepEqual(await size(), original);
});

test('compact panes keep their controls when storage is blocked and the screen changes', async t => {
  const page = await playground(t);
  await page.addInitScript(() =>
    Object.defineProperty(globalThis, 'localStorage', {
      get() {
        throw new Error('blocked');
      },
    }),
  );
  await page.reload();
  const handles = page.getByRole('separator');
  for (const width of [900, 901, 1000, 1001]) {
    await page.setViewportSize({ width, height: 660 });
    if (width === 900) {
      assert.equal(await handles.count(), 0);
      continue;
    }
    const rows = handles.last();
    await rows.waitFor();
    const inspector = page.locator('.inspect');
    assert.equal((await inspector.boundingBox()).height, width <= 1000 ? 220 : 188);
    if (width !== 901) continue;
    for (const [handle, key] of [
      [handles.first(), 'ArrowRight'],
      [rows, 'ArrowUp'],
    ]) {
      for (let step = 0; step < 8; step++) await handle.press(key);
    }
    const chat = page.locator('.chat');
    const box = await chat.boundingBox();
    assert.equal(box.width, 400);
    assert.equal(box.height, 320);
    await chat.getByLabel('Message', { exact: true }).fill('A table for 5?');
    await chat.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByText('Run 2', { exact: true }).waitFor();
    await rows.press('Enter');
    await handles.first().press('Enter');
    await page.waitForFunction(
      h => globalThis.document.querySelector('.inspect').offsetHeight === h,
      width <= 1000 ? 220 : 188,
    );
  }
});
