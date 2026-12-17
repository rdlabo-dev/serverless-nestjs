# @agent-inside/nestjs

Use your booking service in a tool, then inject the agent or MCP server
into the controller that serves your guests.

Register an existing [agent](https://github.com/rdlabo-dev/agent-inside/blob/main/README.md#share-your-first-tool), MCP server or both in your NestJS 12 application. Import the module where the controller lives.

```sh
npm install @agent-inside/core @agent-inside/nestjs '@nestjs/common@^12.0.0'
```

```ts
import { Inject, Module } from '@nestjs/common';
import { AGENT_INSIDE, AgentInsideModule } from '@agent-inside/nestjs';

// Supply the instances your application created.
const services = { agent, mcp };

@Module({ imports: [AgentInsideModule.forRoot(services)] })
export class AppModule {}

// In a controller constructor use @Inject(AGENT_INSIDE) private readonly inside: typeof services
```

Supply either entry point or both. The module does not install routes or require an MCP runtime.
For dependency injection use `forRootAsync({ provides, imports, inject, useFactory })`.
Declare `provides: ['agent']`, `['mcp']`, or `['agent', 'mcp']` so Nest can register the tokens before the factory runs.
The factory must return exactly the declared services. A mismatch fails at startup.
Annotate the injected value with `Awaited<ReturnType<typeof factory>>` to keep its overloads.
Nest resolves tokens at runtime and cannot verify a manually written parameter annotation.

Keep services stateless. Pass trusted chat identity on each run and authenticate each MCP request.
See the [Lambda example](https://github.com/rdlabo-dev/agent-inside/tree/main/examples/typescript/serverless-nestjs/).

## Named instances

```ts
import { Injectable, Module, Optional } from '@nestjs/common';
import { AgentInsideModule, InjectAgent, InjectMcpServer } from '@agent-inside/nestjs';

@Injectable()
class Inventory {
  constructor(
    @InjectAgent('customer') readonly customerAgent: typeof customer,
    @InjectAgent('staff') readonly staffAgent: typeof staff,
    @InjectMcpServer('staff') readonly staffServer: typeof server,
    @Optional() @InjectMcpServer('customer') readonly customerServer?: typeof server,
  ) {}
}

@Module({
  imports: [
    AgentInsideModule.forRoot({ name: 'customer', agent: customer }),
    AgentInsideModule.forRootAsync({
      name: 'staff',
      provides: ['agent', 'mcp'],
      useFactory: async () => ({ agent: staff, mcp: server }),
    }),
  ],
  providers: [Inventory],
})
export class InventoryModule {}
```

Choose a unique name per application. Register the default once by omitting the name.
Import the same dynamic module object in multiple places to share one registration.
Separate registrations with the same name fail during bootstrap. Use singleton dependencies. Request-scoped dependencies fail at startup. The factory runs once per registration in each application.
Only supplied services have injection tokens. Required injection of a missing service fails at startup.
Use Nest's `@Optional()` to receive `undefined` when the service is absent.
Use `getAgentToken(name)` and `getMcpToken(name)` in factory dependencies or test overrides.

## Upgrading tools

Register the catalog once. Supply the authenticated principal and services per request, including on resume.
See the [breaking changes and migration guide](https://github.com/rdlabo-dev/agent-inside/blob/main/docs/typescript/tool-migration.md).
