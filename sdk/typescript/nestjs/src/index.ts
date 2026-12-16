import { Inject, Module, type DynamicModule, type FactoryProvider, type ModuleMetadata } from '@nestjs/common';

export const AGENT_INSIDE = Symbol('AGENT_INSIDE');

// Structural contracts keep the MCP SDK optional and preserve the caller's overloads.
type AgentInstance = { run: (...args: never[]) => Promise<unknown> };
type ServerInstance = { handle: (...args: never[]) => Promise<Response> };
type Instances = { agent: AgentInstance; mcp: ServerInstance };
type Service = keyof Instances;
type Services = { agent: AgentInstance; mcp?: ServerInstance } | { agent?: AgentInstance; mcp: ServerInstance };
type Declaration = readonly ['agent'] | readonly ['mcp'] | readonly ['agent', 'mcp'] | readonly ['mcp', 'agent'];
type Declared<P extends Declaration> = P extends readonly ['agent'] ? { agent: AgentInstance; mcp?: never }
  : P extends readonly ['mcp'] ? { agent?: never; mcp: ServerInstance } : Instances;
type FactoryOptions<Args extends unknown[], T extends Services> = {
  name?: string;
  imports?: ModuleMetadata['imports'];
  inject?: FactoryProvider['inject'];
  useFactory: (...args: Args) => T | Promise<T>;
};
const keys: readonly Service[] = ['agent', 'mcp'];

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
    return this.register(keys.filter(key => services[key] !== undefined), { name: services.name, useFactory: () => services });
  }

  static forRootAsync<const P extends Declaration, Args extends unknown[]>(
    options: FactoryOptions<Args, Declared<P>> & { provides: P },
  ): DynamicModule {
    const provides = Array.isArray(options.provides) ? [...options.provides] : [];
    if (!provides.length || new Set(provides).size !== provides.length || !provides.every(key => keys.includes(key)))
      throw new TypeError('Declare each provided service once in provides (agent, mcp, or both).');
    return this.register(provides, options);
  }

  private static register<Args extends unknown[]>(provides: Service[], options: FactoryOptions<Args, Services>): DynamicModule {
    const { name, imports = [], inject = [], useFactory } = options;
    // A distinct token also distinguishes separate registrations under Nest's deep-hash strategy.
    const registration = Symbol(crypto.randomUUID());
    const initialized = Symbol("initialized services");
    const services = name === undefined ? AGENT_INSIDE : token('services', name);
    const providers = provides.map(key => ({
      provide: token(key, name),
      inject: [services],
      useFactory: (value: Services) => value[key],
    }));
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
            if (keys.some(key => provides.includes(key) !== (value[key] !== undefined)))
              throw new TypeError('Agent Inside factory result must match the declared services in provides.');
            state.ready = true;
            return value;
          },
        },
        { provide: services, useExisting: initialized },
        ...providers,
      ],
      exports: [...(name === undefined ? [services] : []), ...providers.map(p => p.provide)],
    };
  }
}
