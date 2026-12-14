import { Module, type DynamicModule, type FactoryProvider, type ModuleMetadata } from '@nestjs/common';

export const AGENT_INSIDE = Symbol('AGENT_INSIDE');

// Structural contracts keep the MCP SDK optional and preserve the caller's overloads.
type AgentInstance = { run: (...args: never[]) => Promise<unknown> };
type ServerInstance = { handle: (...args: never[]) => Promise<Response> };
type Services = { agent: AgentInstance; mcp?: ServerInstance } | { agent?: AgentInstance; mcp: ServerInstance };

function validate<T extends Services>(services: T): T {
  if (
    !services ||
    (!services.agent && !services.mcp) ||
    (services.agent !== undefined && typeof services.agent?.run !== 'function') ||
    (services.mcp !== undefined && typeof services.mcp?.handle !== 'function')
  ) {
    throw new TypeError('Provide an Agent Inside agent, MCP server, or both.');
  }
  return services;
}

@Module({})
export class AgentInsideModule {
  static forRoot<T extends Services>(services: T): DynamicModule {
    return {
      module: AgentInsideModule,
      providers: [{ provide: AGENT_INSIDE, useValue: validate(services) }],
      exports: [AGENT_INSIDE],
    };
  }

  static forRootAsync<T extends Services, Args extends unknown[]>(options: {
    imports?: ModuleMetadata['imports'];
    inject?: FactoryProvider['inject'];
    useFactory: (...args: Args) => T | Promise<T>;
  }): DynamicModule {
    const { imports = [], inject = [], useFactory } = options;
    return {
      module: AgentInsideModule,
      imports,
      providers: [
        {
          provide: AGENT_INSIDE,
          inject,
          useFactory: async (...args: Args) => validate(await useFactory(...args)),
        },
      ],
      exports: [AGENT_INSIDE],
    };
  }
}
