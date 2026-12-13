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

export interface McpRequestOptions<C extends object, Name extends string> {
  context: C;
  allowedTools: readonly Name[];
}

export interface McpServer<C extends object, Name extends string> {
  handle(request: Request, options: McpRequestOptions<C, Name>): Promise<Response>;
}
export function createMcpServer<T extends PortableTools>(
  options: McpServerOptions<never, keyof T & string> & { tools: T },
): McpServer<ToolServices<T>, keyof T & string>;
export function createMcpServer<C extends object, Name extends string>(
  options: McpServerOptions<C, Name>,
): McpServer<C, Name>;
export function createMcpServer<C extends object, Name extends string>(options: McpServerOptions<C, Name>) {
  const { name, version } = options;
  const origins = new Set(options.allowedOrigins);
  const catalog = bindTools<C>(options.tools).map(({ name, description, kind, parameters, execute }) => {
    const hints = options.annotations?.[name as Name];
    const tool: Tool = {
      name,
      description,
      inputSchema: parameters as Tool['inputSchema'],
      annotations: { ...hints, readOnlyHint: kind !== ToolKind.Action },
    };
    return { tool, execute };
  });

  return {
    async handle(request: Request, { context, allowedTools }: McpRequestOptions<C, Name>): Promise<Response> {
      const origin = request.headers.get('origin');
      if (origin !== null && !origins.has(origin)) return new Response('Forbidden', { status: 403 });
      if (!context || typeof context !== 'object' || !Array.isArray(allowedTools))
        return new Response('Forbidden', { status: 403 });
      const allowed = new Set<string>(allowedTools);
      const visible = catalog.filter(({ tool }) => allowed.has(tool.name));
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
