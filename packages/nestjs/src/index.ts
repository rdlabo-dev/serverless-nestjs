import { Inject, Module, type DynamicModule, type FactoryProvider, type ModuleMetadata } from '@nestjs/common';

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

function token(service: 'agent' | 'mcp' | 'services', name?: string) {
  if (name !== undefined && (typeof name !== 'string' || !name || name.trim() !== name))
    throw new TypeError('Expected a nonempty registration name without surrounding whitespace.');
  return Symbol.for(JSON.stringify(['@agent-inside/nestjs', service, name]));
}

export function getAgentToken(name?: string): symbol { return token('agent', name); }
export function getMcpToken(name?: string): symbol { return token('mcp', name); }
export function InjectAgent(name?: string): ReturnType<typeof Inject> { return Inject(getAgentToken(name)); }
export function InjectMcpServer(name?: string): ReturnType<typeof Inject> { return Inject(getMcpToken(name)); }

// Nest instantiates this module once per application context, even across imports.
class Registrations {
  private readonly names = new Set<string | undefined>();
  claim(name?: string) {
    if (this.names.has(name)) throw new TypeError('Duplicate Agent Inside registration: ' + (name ?? '(default)'));
    this.names.add(name);
  }
}
@Module({ providers: [Registrations], exports: [Registrations] })
class RegistryModule {}

@Module({})
export class AgentInsideModule {
  static forRoot<T extends Services>(services: T & { name?: string }): DynamicModule {
    validate(services);
    return this.forRootAsync({ name: services.name, useFactory: () => services });
  }

  static forRootAsync<T extends Services, Args extends unknown[]>(options: {
    name?: string;
    imports?: ModuleMetadata['imports'];
    inject?: FactoryProvider['inject'];
    useFactory: (...args: Args) => T | Promise<T>;
  }): DynamicModule {
    const { name, imports = [], inject = [], useFactory } = options;
    // A distinct token also distinguishes separate registrations under Nest's deep-hash strategy.
    const registration = Symbol(crypto.randomUUID());
    const initialized = Symbol("initialized services");
    const services = name === undefined ? AGENT_INSIDE : token('services', name);
    const agent = getAgentToken(name);
    const mcp = getMcpToken(name);
    return {
      module: AgentInsideModule,
      imports: [RegistryModule, ...imports],
      providers: [
        {
          provide: registration,
          inject: [Registrations],
          useFactory: (registry: Registrations) => {
            registry.claim(name);
            return {
              ready: false,
              onModuleInit() {
                if (!this.ready) throw new TypeError('Agent Inside requires singleton factory dependencies.');
              },
            };
          },
        },
        {
          provide: initialized,
          inject: [registration, ...inject],
          useFactory: async (state: { ready: boolean }, ...args: Args) => {
            const value = validate(await useFactory(...args));
            state.ready = true;
            return value;
          },
        },
        { provide: services, useExisting: initialized },
        { provide: agent, inject: [services], useFactory: (value: T) => value.agent },
        { provide: mcp, inject: [services], useFactory: (value: T) => value.mcp },
      ],
      exports: name === undefined ? [services, agent, mcp] : [agent, mcp],
    };
  }
}
