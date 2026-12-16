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
      provides: ['agent', 'mcp'],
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
  await assert.rejects(check(AgentInsideModule.forRootAsync({ provides: ['agent'], useFactory: async () => ({}) })), /Provide an Agent/);
});

import { InjectAgent, InjectMcpServer, getAgentToken, getMcpToken } from '../dist/index.js';

const open = (imports, providers = []) => NestFactory.createApplicationContext(
  { module: class Root {}, imports, providers }, { logger: false, abortOnError: false },
);

test('omitted tokens fail required injection and support @Optional()', async () => {
  for (const [registration, inject, token] of [
    [AgentInsideModule.forRoot({ agent }), InjectMcpServer(), getMcpToken()],
    [AgentInsideModule.forRootAsync({ name: 'staff', provides: ['mcp'], useFactory: async () => ({ mcp }) }),
      InjectAgent('staff'), getAgentToken('staff')],
  ]) {
    class Consumer {
      constructor(value) { this.value = value; }
    }
    inject(Consumer, undefined, 0);
    await assert.rejects(open([registration], [Consumer]), /resolve dependencies of the Consumer/);
    Optional()(Consumer, undefined, 0);
    const app = await open([registration], [Consumer]);
    try {
      assert.throws(() => app.get(token), /could not find/i);
      assert.equal(app.get(Consumer).value, undefined);
    } finally { await app.close(); }
  }
});

test('async services must match a nonempty declaration with unique keys', async () => {
  for (const provides of [undefined, [], ['agent', 'agent'], ['unknown'], 'agent'])
    assert.throws(() => AgentInsideModule.forRootAsync({ provides, useFactory: () => ({ agent }) }), /provides/);
  for (const [provides, result] of [
    [['agent'], { mcp }], [['mcp'], { agent, mcp }], [['mcp', 'agent'], { agent }],
  ]) {
    const registration = AgentInsideModule.forRootAsync({ provides, useFactory: async () => result });
    await assert.rejects(open([registration]), /must match/);
  }
});

test('named and default services share one factory per registration and application', async () => {
  const staff = { async run() {} };
  let count = 0;
  const named = AgentInsideModule.forRootAsync({
    provides: ['agent', 'mcp'],
    name: 'staff', useFactory: async () => { count++; return { agent: staff, mcp }; },
  });
  class Controller {
    constructor(customer, admin, server) { Object.assign(this, { customer, admin, server }); }
  }
  InjectAgent()(Controller, undefined, 0);
  InjectAgent('staff')(Controller, undefined, 1);
  InjectMcpServer('staff')(Controller, undefined, 2);
  for (const n of [1, 2]) {
    const app = await open([AgentInsideModule.forRoot({ agent }), named, named], [Controller]);
    try {
      const c = app.get(Controller);
      assert.equal(c.customer, agent);
      assert.equal(c.admin, staff);
      assert.equal(c.server, mcp);
      assert.equal(app.get(getAgentToken('staff')), staff);
      assert.equal(app.get(getMcpToken('staff')), mcp);
      assert.equal(count, n);
    } finally { await app.close(); }
  }
});

test('rejects invalid and duplicate names, including mixed factory registrations', async () => {
  for (const name of ['', ' other', null]) assert.throws(() => AgentInsideModule.forRoot({ name, agent }));
  for (const name of ['staff', undefined]) {
    const sync = AgentInsideModule.forRoot({ name, agent });
    const asyncModule = AgentInsideModule.forRootAsync({ name, provides: ['mcp'], useFactory: async () => ({ mcp }) });
    await assert.rejects(open([sync, asyncModule]), /Duplicate Agent Inside/);
  }
});

test('a local provider can replace a named agent without changing its MCP server', async () => {
  const fake = { async run() { return 'mock'; } };
  class Consumer {
    constructor(value) { this.value = value; }
  }
  InjectAgent('test')(Consumer, undefined, 0);
  const app = await open([AgentInsideModule.forRoot({ name: 'test', agent, mcp })],
    [Consumer, { provide: getAgentToken('test'), useValue: fake }]);
  try {
    assert.equal(app.get(Consumer).value, fake);
    assert.equal(app.get(getMcpToken('test')), mcp);
  } finally { await app.close(); }
});

import { Optional, Scope } from '@nestjs/common';

test('request-scoped dependencies fail during bootstrap before any factory invocation', async () => {
  let calls = 0;
  await assert.rejects(open([AgentInsideModule.forRootAsync({
    provides: ['agent'],
    imports: [{
      module: class Auth {},
      providers: [{ provide: 'user', scope: Scope.REQUEST, useFactory: () => 'alice' }],
      exports: ['user'],
    }],
    inject: ['user'],
    useFactory() { calls++; return { agent }; },
  })]), /singleton factory dependencies/);
  assert.equal(calls, 0);
});

test('deep-hash distinguishes independent registrations from a shared module', async () => {
  for (const name of ['staff', undefined]) {
    let calls = 0;
    const build = () => AgentInsideModule.forRootAsync({ name, provides: ['agent'], useFactory() { calls++; return { agent }; } });
    const shared = build();
    const start = imports => NestFactory.createApplicationContext({ module: class Root {}, imports },
      { logger: false, abortOnError: false, moduleIdGeneratorAlgorithm: 'deep-hash' });
    const app = await start([shared, shared]);
    await app.close();
    assert.equal(calls, 1);
    await assert.rejects(start([shared, build()]), /Duplicate Agent Inside/);
    assert.ok(calls <= 2);
  }
});

test('a test replacing the default public token does not fail factory scope validation', async () => {
  const registration = AgentInsideModule.forRoot({ agent });
  const replacement = { agent: { async run() { return 'stub'; } } };
  registration.providers = registration.providers.map(p =>
    p.provide === AGENT_INSIDE ? { provide: AGENT_INSIDE, useValue: replacement } : p);
  const app = await open([registration]);
  try {
    assert.equal(app.get(AGENT_INSIDE), replacement);
    assert.equal(app.get(getAgentToken()), replacement.agent);
  } finally { await app.close(); }
});
