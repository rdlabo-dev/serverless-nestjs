import { Module, Injectable } from '@nestjs/common';
import { ToolKind } from '@agent-inside/core';
import { createAgent } from '@agent-inside/core/ai-sdk';
import { tool } from '@agent-inside/core';
import { createMcpServer } from '@agent-inside/mcp';
import { AgentInsideModule } from '@agent-inside/nestjs';
import { z } from 'zod';
import { InventoryController } from './inventory.controller.js';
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
    agent: createAgent({ provider, tools }),
    mcp: createMcpServer({ name: 'inventory', version: '1.0.0', tools }),
  };
}
export type Services = ReturnType<typeof register>;

@Module({
  imports: [AgentInsideModule.forRootAsync({
    provides: ['agent', 'mcp'],
    imports: [StockModule],
    inject: [Inventory],
    useFactory: register,
  })],
  controllers: [InventoryController],
})
export class InventoryModule {}
