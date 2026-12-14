import { Controller, Get, Module } from '@nestjs/common';

@Controller()
class AppController {
  @Get()
  hello() {
    return 'Hello World!';
  }
}

@Module({ controllers: [AppController] })
export class AppModule {}

// The original Lambda example builds and runs without Agent Inside installed.
export async function applicationModule() {
  if (process.env.ENABLE_INVENTORY !== '1') return AppModule;
  const path = './assistant/inventory.module.js';
  const { InventoryModule } = await import(path);
  return { module: AppModule, imports: [InventoryModule] };
}
