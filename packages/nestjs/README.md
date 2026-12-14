# @agent-inside/nestjs

Register existing instances in a NestJS 12 module. Import the module where the controller lives.

```ts
import { Inject, Module } from '@nestjs/common';
import { AGENT_INSIDE, AgentInsideModule } from '@agent-inside/nestjs';

const services = { agent, mcp };

@Module({ imports: [AgentInsideModule.forRoot(services)] })
export class AppModule {}

// In a controller constructor use @Inject(AGENT_INSIDE) private readonly inside: typeof services
```

Supply either entry point or both. The module does not install routes or require an MCP runtime.
Use one registration per importing module. For dependency injection use
`forRootAsync({ imports, inject, useFactory })` with a factory returning the same shape.
Annotate the injected value with `Awaited<ReturnType<typeof factory>>` to keep its overloads.
Nest resolves tokens at runtime and cannot verify a manually written parameter annotation.

Keep services stateless. Pass trusted chat identity on each run and authenticate each MCP request.
See the [Lambda example](https://github.com/rdlabo-dev/agent-inside/tree/master/examples/serverless-nestjs).
