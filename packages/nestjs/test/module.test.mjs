import assert from 'node:assert/strict';
import test from 'node:test';
import { NestFactory } from '@nestjs/core';
import { AGENT_INSIDE, AgentInsideModule } from '../dist/index.js';

const agent = { async run() {} };
const mcp = {
  async handle() {
    return new Response();
  },
};
async function check(registration, services) {
  const app = await NestFactory.createApplicationContext(registration, { logger: false, abortOnError: false });
  try {
    assert.equal(app.get(AGENT_INSIDE), services);
  } finally {
    await app.close();
  }
}
test('preserves each instance without requiring both entry points', async () => {
  for (const services of [{ agent }, { mcp }, { agent, mcp }])
    await check(AgentInsideModule.forRoot(services), services);
  for (const bad of [{}, { agent: {} }, { agent, mcp: 42 }])
    assert.throws(() => AgentInsideModule.forRoot(bad), TypeError);
});
test('resolves imported providers once before exposing the registration', async () => {
  const services = { agent, mcp };
  let calls = 0;
  await check(
    AgentInsideModule.forRootAsync({
      imports: [{ module: class Inventory {}, providers: [{ provide: 'stock', useValue: 12 }], exports: ['stock'] }],
      inject: ['stock'],
      useFactory: async (stock) => {
        assert.equal(stock, 12);
        calls++;
        return services;
      },
    }),
    services,
  );
  assert.equal(calls, 1);
  await assert.rejects(check(AgentInsideModule.forRootAsync({ useFactory: async () => ({}) })), /Provide an Agent/);
});
