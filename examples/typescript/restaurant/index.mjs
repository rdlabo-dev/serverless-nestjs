import { authorizedTools } from '@agent-inside/core';
import assert from 'node:assert/strict';
import { z } from 'zod';
import { agentError, readAgentRequest } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { createAgentClient } from '@agent-inside/core/client';
import { createMcpServer } from '@agent-inside/mcp';
import { connect } from '../support/local-auth.mjs';
import { auth, offlineRead, Scope, principal, tools } from '../support/staff.mjs';

// The offline model calls the shortage read with the SKU supplied by the user.
const { provider } = offlineRead('shortage');
const agent = createAgent({ model: aiSdk(provider), tools: authorizedTools(auth, tools) });
const mcp = createMcpServer({ name: 'restaurant', version: '1', tools, auth });
const shortage = z.strictObject({ sku: z.string(), missing: z.int().nonnegative() });
const estimate = shortage.extend({ budget: z.int().nonnegative() });
const centsPerBottle = 1500;

// The server supplies the signed-in staff member and a separate token allowance.
async function estimateOrder(request) {
  if (request.method !== 'POST') return agentError('method_not_allowed');
  const body = await readAgentRequest(request).catch(() => undefined);
  if (!body || Object.keys(body.context).length || typeof body.message !== 'string')
    return agentError('invalid_request');
  const turn = await agent.run(body.message, {
    principal,
    threadId: null,
    signal: request.signal,
    output: shortage,
    budget: { limitTokens: 1000, usedTokens: 0 },
  });
  if (turn.finishReason !== 'completed') return turn.toResponse();
  return turn.toResponse({
    serialize: ({ sku, missing }) => ({ sku, missing, budget: missing * centsPerBottle }),
  });
}

// Both transports stay in memory. The HTTP client validates only the business payload.
const client = createAgentClient({
  endpoint: 'https://restaurant.example/order-estimate',
  replySchema: estimate,
  fetch: (url, init) => estimateOrder(new Request(url, init)),
});
const result = await client.send('red');
assert.equal(result.finishReason, 'completed');
const { data, meta } = result;
assert.deepEqual(data, { sku: 'red', missing: 8, budget: 12000 });
assert.equal(meta.budget.limitTokens, 1000);
assert.ok(meta.usage.totalTokens > 0);
assert.equal(meta.budget.usedTokens, meta.usage.totalTokens);
console.log(`Chat: order ${data.missing} bottles of ${data.sku}. Estimated cost $${(data.budget / 100).toFixed(2)}.`);
console.log(`Model: ${meta.usage.totalTokens} of ${meta.budget.limitTokens} tokens used.`);

const staff = await connect(mcp, auth, [Scope.Read]);
try {
  const result = await staff.callTool({ name: 'shortage', arguments: { sku: data.sku } });
  assert.ok(!result.isError);
  assert.deepEqual(result.structuredContent, { sku: data.sku, missing: data.missing });
  console.log(`MCP: ${result.structuredContent.missing} bottles short of the target.`);
} finally {
  await staff.close();
}
