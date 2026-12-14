import test from 'node:test';
import assert from 'node:assert/strict';
import { createReplyCatalog } from '@agent-inside/core/presentation';
import { bindTools } from '@agent-inside/core/tools';

const cards = createReplyCatalog('urn:demo');
const sources = { photo: { component: 'Image', description: 'Product image' } };
const input = { a2uiRendererCapabilities: { '1.0': { supportedCatalogIds: ['urn:demo'] } } };

test('bind only negotiated sources to the current user and deduplicate requests', async () => {
  let calls = 0;
  const presentation = cards.presentation({
    sources,
    async read(ids, ctx) {
      calls++;
      assert.deepEqual(ids, ['photo']);
      return { values: new Map([['photo', { component: 'Text', text: ctx.label }]]) };
    },
  });
  assert.equal(presentation({}, {}), undefined);
  const execute = async (ctx) => {
    const [operation] = bindTools(presentation(input, ctx));
    return operation.execute(
      {
        message: 'Result',
        components: [
          { id: 'a', source: 'photo' },
          { id: 'b', source: 'photo' },
        ],
      },
      { context: {} },
    );
  };
  const [a, b, none] = await Promise.all([execute({ label: 'first' }), execute({ label: 'second' }), execute(null)]);
  assert.equal(calls, 2);
  assert.equal(none, undefined);
  assert.equal(a.surface.createSurface.components[1].text, 'first');
  assert.equal(b.surface.createSurface.components[2].text, 'second');
  assert.notEqual(a.surface.createSurface.surfaceId, b.surface.createSurface.surfaceId);
});

test('reject cycles, duplicate IDs, disconnected layouts, unknown sources and model URLs before resolving', async () => {
  for (const components of [
    [{ id: 'root', component: 'Card', child: 'root' }],
    [
      { id: 'root', source: 'photo' },
      { id: 'root', source: 'photo' },
    ],
    [
      { id: 'root', source: 'photo' },
      { id: 'unused', component: 'Text', text: 'hidden' },
    ],
    [{ id: 'root', source: 'constructor' }],
    [{ id: 'root', component: 'Image', url: 'https://example.org' }],
  ])
    assert.equal(
      await cards.present({ message: 'test', components }, sources, () => assert.fail('unexpected read')),
      undefined,
    );
});

test('nested media uses a verified source and history contains the label only', async () => {
  const result = await cards.present(
    {
      message: 'Recipe',
      components: [
        { id: 'root', component: 'Card', child: 'row' },
        { id: 'row', component: 'Row', children: ['photo', 'title'] },
        { id: 'title', component: 'Text', text: 'Tart' },
        { id: 'photo', source: 'photo' },
      ],
    },
    sources,
    async () => ({
      values: new Map([
        ['photo', { component: 'Image', url: 'https://example.org/photo', '@accessibility': { label: 'Apple' } }],
      ]),
    }),
  );
  assert.equal(result.historySummary, 'Recipe\nTart\nImage: Apple');
  assert.ok(cards.schema.safeParse(result.surface).success);
});

test('stored surfaces must use the negotiated catalog and a valid tree', () => {
  const surface = cards.createSurface([{ id: 'root', component: 'Text', text: 'Receipt' }]);
  assert.equal(createReplyCatalog('urn:other').schema.safeParse(surface).success, false);
  surface.createSurface.components = [{ id: 'root', component: 'Card', child: 'root' }];
  assert.equal(cards.schema.safeParse(surface).success, false);
});

test('ordered sources render once with safe plain alternatives and bounded history', async () => {
  const { answerHistory } = await import('@agent-inside/core/presentation');
  const values = new Map([
    ['photo', { component: 'Image', url: 'https://example.org/private.jpg', '@accessibility': { label: 'red' } }],
    ['label', { component: 'Text', text: 'Product' }],
  ]);
  const card = cards.render(['label', 'photo', 'photo'], { values });
  assert.equal(card.surface.createSurface.components.length, 2);
  assert.equal(card.historySummary, 'Product\nImage: red');
  const plain = cards.render(['label', 'photo'], { values, plain: true, separator: ' ' });
  assert.equal(plain.message, 'Product red');
  assert.equal(plain.surface, undefined);
  assert.equal(answerHistory('updated', [], card), 'Product\nImage: red\nupdated');
  assert.equal(cards.render(['missing'], { values }), undefined);
});

test('source-only links cover free text, nested text and the negotiated tool', async () => {
  const catalog = createReplyCatalog('urn:demo', { links: 'sources' });
  const url = 'https://example.org/item';
  const link = { component: 'Link', text: 'Item', url };
  const sources = { item: { component: 'Link', description: 'Shop' } };
  const read = async () => ({
    values: new Map([
      ['item', link],
      ['extra', { ...link, url: 'https://other.example' }],
    ]),
  });
  const components = [{ id: 'shop', source: 'item' }];
  const present = (message, components) => catalog.present({ message, components }, sources, read);
  assert.equal((await present('Open ' + url, components)).message, 'Open ' + url);
  for (const end of ['.', '。', '、', '」']) {
    const sentence = 'Open ' + url + end;
    assert.equal((await present(sentence, components)).message, sentence);
  }
  const punctuation = ','.repeat(100_000);

  const host = 'https://example.org';
  const hostRead = async () => ({ values: new Map([['item', { ...link, url: host }]]) });
  assert.equal(await catalog.present({ message: host + '。test.invalid', components }, sources, hostRead), undefined);
  const draft = catalog.draft(['item'], { ...(await hostRead()), message: 'Open', instructions: 'Explain' });
  assert.equal((await draft.resolve(async () => host + punctuation + 'x')).message, 'Open');
  assert.equal((await draft.resolve(async () => host + punctuation)).message, host + punctuation);
  const unsafe = host + '。test.invalid';
  assert.equal((await draft.resolve(async () => unsafe)).message, 'Open');
  for (const message of ['HTTPS://other.example', url + '?redirect=1', 'https://other.example', url + '#new']) {
    assert.equal(await present(message, []), undefined);
    assert.equal(await present('Open', [...components, { id: 'note', component: 'Text', text: message }]), undefined);
  }
  const [op] = bindTools(catalog.presentation({ sources, read })(input, {}));
  assert.equal(await op.execute({ message: 'HTTPS://other.example', components }, { context: {} }), undefined);
  assert.ok(await cards.present({ message: 'https://other.example', components: [] }, {}, read));
});

test('draft uses selected evidence and retains verified fallback and history', async () => {
  const catalog = createReplyCatalog('demo', { links: 'sources' });
  const values = new Map([
    ['item', { component: 'Text', text: 'Stock' }],
    ['photo', { component: 'Image', url: 'https://private.example', '@accessibility': { label: 'Image' } }],
    ['unused', { component: 'Text', text: 'secret' }],
  ]);
  const draft = catalog.draft(['item', 'photo'], { values, instructions: 'Explain', requiredText: ['Stock'] });
  for (const text of ['Stock HTTPS://other.example', 'wrong', 'Stock https://private.example']) {
    const reply = await draft.resolve(async () => text);
    assert.equal(reply.message, 'Stock');
    assert.ok(!reply.historySummary.includes('example'));
  }
  const reply = await draft.resolve(async (_, facts) => {
    assert.deepEqual(facts.components, ['Image']);
    assert.ok(!JSON.stringify(facts).includes('private.example'));
    assert.ok(!JSON.stringify(facts).includes('secret'));
    return 'Stock summary';
  });
  assert.match(reply.historySummary, /Stock summary/);
});
