import { Module, Injectable } from '@nestjs/common';
import { ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core';
import { aiSdk } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { z } from 'zod';
import { INVENTORY_AGENT, InventoryController } from './inventory.controller.js';
import { provider } from './offline.js';

@Injectable()
class Inventory {
  count(shop: string, sku: string) {
    return sku === 'red' ? (shop === 'east' ? 12 : 8) : 0;
  }
}

@Module({ providers: [Inventory], exports: [Inventory] })
class StockModule {}

function register(inventory: Inventory) {
  const tools = {
    stock: tool({
      enabled: true,
      kind: ToolKind.Read,
      description: 'Look up stock by SKU',
      inputSchema: z.strictObject({ sku: z.string().min(1).max(40) }),
      execute: async ({ sku }, { context }: { context: { shop: string } }) => ({
        sku,
        count: inventory.count(context.shop, sku),
      }),
    }),
  };
  return {
    agent: createAgent({ model: aiSdk(provider), tools }),
    mcp: createMcpServer({ name: 'inventory', version: '1.0.0', tools }),
  };
}
export type Services = ReturnType<typeof register>;

@Module({
  imports: [StockModule],
  providers: [{ provide: INVENTORY_AGENT, inject: [Inventory], useFactory: register }],
  controllers: [InventoryController],
})
export class InventoryModule {}
