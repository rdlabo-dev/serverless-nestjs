import {
  bindTools,
  ToolKind,
  type PortableTools,
  type ToolServices,
  type ToolOperation,
} from '@agent-inside/core/tools';
import { createMcpHandler, ProtocolError, ProtocolErrorCode, Server, type Tool } from '@modelcontextprotocol/server';
import { failure, result } from './result.js';

export interface McpServerOptions<C extends object, Name extends string> {
  name: string;
  version: string;
  tools: Record<Name, ToolOperation<C>>;
  annotations?: Partial<
    Record<NoInfer<Name>, { destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }>
  >;
  /** Exact browser origins. Requests without an Origin header are also accepted. */
  allowedOrigins?: readonly string[];
}

export type McpRequestOptions<C extends object, Name extends string> = { context: C } & (
  { allowedTools: readonly Name[]; permissions?: never } | { permissions: readonly string[]; allowedTools?: never }
);

export interface McpServer<C extends object, Name extends string> {
  handle(request: Request, options: McpRequestOptions<C, Name>): Promise<Response>;
}
export interface McpAuth<C extends object> {
  authenticate(request: Request): Promise<{ context: C; permissions: readonly string[] } | Response>;
}
export interface AuthenticatedMcpServer {
  handle(request: Request): Promise<Response>;
}

export function createMcpServer<T extends PortableTools>(
  options: McpServerOptions<never, keyof T & string> & {
    tools: T;
    auth: McpAuth<ToolServices<NoInfer<T>>>;
  },
): AuthenticatedMcpServer;
export function createMcpServer<T extends PortableTools>(
  options: McpServerOptions<never, keyof T & string> & { tools: T; auth?: never },
): McpServer<ToolServices<T>, keyof T & string>;
export function createMcpServer<C extends object, Name extends string>(
  options: McpServerOptions<C, Name> & { auth?: never },
): McpServer<C, Name>;
export function createMcpServer<C extends object, Name extends string>(
  options: McpServerOptions<C, Name> & {
    auth?: McpAuth<C>;
  },
) {
  const { auth } = options;
  if ('auth' in options && typeof auth?.authenticate !== 'function') throw new TypeError('Invalid MCP auth');
  const { name, version } = options;
  const origins = new Set(options.allowedOrigins);
  const catalog = bindTools<C>(options.tools).map(
    ({ name, description, kind, parameters, execute, permits, permissions }) => {
      if (auth && !permissions) throw new TypeError('Declare permissions on authenticated tool: ' + name);
      const hints = options.annotations?.[name as Name];
      const tool: Tool = {
        name,
        description,
        inputSchema: parameters as Tool['inputSchema'],
        annotations: { ...hints, readOnlyHint: kind !== ToolKind.Action },
      };
      return { tool, execute, permits };
    },
  );

  return {
    async handle(request: Request, supplied?: McpRequestOptions<C, Name>): Promise<Response> {
      const origin = request.headers.get('origin');
      if (origin !== null && !origins.has(origin)) return new Response('Forbidden', { status: 403 });
      // When configured, only the authenticator may supply a grant.
      const access = auth ? await auth.authenticate(request) : supplied;
      if (access instanceof Response) return access;
      if (!access) return new Response('Forbidden', { status: 403 });
      const { context } = access;
      const permissions = access.permissions;
      const names = 'allowedTools' in access ? access.allowedTools : undefined;
      if (
        !context ||
        typeof context !== 'object' ||
        (permissions === undefined ? auth || !Array.isArray(names) : !Array.isArray(permissions) || names !== undefined)
      )
        return new Response('Forbidden', { status: 403 });
      const grants = permissions && [...permissions];
      const visible = catalog.filter(
        ({ tool, permits }) => permits(grants) && (!names || names.includes(tool.name as Name)),
      );
      return createMcpHandler(() => {
        const server = new Server({ name, version }, { capabilities: { tools: {} } });
        server.setRequestHandler('tools/list', () => ({ tools: visible.map(({ tool }) => tool) }));
        server.setRequestHandler('tools/call', async ({ params }, { mcpReq }) => {
          // Never trust a prior listing. Only this authenticated request's catalog exists here.
          const operation = visible.find(({ tool }) => tool.name === params.name);
          if (!operation) throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown tool');
          const abortSignal = AbortSignal.any([request.signal, mcpReq.signal]);
          let invalid: string[] | undefined;
          try {
            const value = await operation.execute(params.arguments ?? {}, {
              context,
              permissions: grants,
              abortSignal,
              onInvalidArguments: (fields) => {
                invalid = fields;
              },
            });
            abortSignal.throwIfAborted();
            if (invalid)
              return failure(
                invalid.length
                  ? 'Invalid arguments. Check ' + invalid.join(', ') + '.'
                  : 'Invalid arguments. Check the tool input schema.',
              );
            return server.projectCallToolResult(result(value), undefined);
          } catch {
            return failure(abortSignal.aborted ? 'Tool call cancelled.' : 'Tool execution failed.');
          }
        });
        return server;
      }).fetch(request);
    },
  };
}
