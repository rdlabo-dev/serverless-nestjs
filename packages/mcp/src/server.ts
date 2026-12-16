import { bindTools, ToolKind, type PortableTools, type ToolServices } from '@agent-inside/core/tools';
import type {
  AuthenticatedMcpServer,
  AuthenticatedMcpServerOptions,
  McpAuth,
  McpRequestOptions,
  McpServer,
  McpServerOptions,
  ProtectedTools,
  ServerOptions,
} from './contracts.js';
import {
  acceptedContent,
  inputRequired,
  CLIENT_CAPABILITIES_META_KEY,
  type ClientCapabilities,
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  Server,
  type Tool,
} from '@modelcontextprotocol/server';
import { bounded, failure, publicSchema, result } from './result.js';

type CatalogOptions<T extends PortableTools, C extends object> = Omit<ServerOptions<T>, 'tools'> & {
  auth?: never;
  tools?: never;
  catalog: { tools: T; access: (context: C, approve?: Approval) => McpRequestOptions<T> };
};
type Challenge = (tool: string) => Promise<Response | undefined>;
type Approval = (name: string, input: unknown, description: string) => Promise<string | undefined>;
export function createMcpServer<T extends PortableTools, C extends object>(
  options: CatalogOptions<T, C>,
): {
  readonly authorization: 'catalog';
  handle: (request: Request, context: C, approve?: Approval, challenge?: Challenge) => Promise<Response>;
};
export function createMcpServer<T extends ProtectedTools>(
  options: AuthenticatedMcpServerOptions<T>,
): AuthenticatedMcpServer;
export function createMcpServer<T extends PortableTools>(options: McpServerOptions<T>): McpServer<T>;
export function createMcpServer<T extends PortableTools, C extends object>(
  options: (ServerOptions<T> & { auth?: McpAuth<ToolServices<T>> }) | CatalogOptions<T, C>,
) {
  if ('catalog' in options) {
    if ('auth' in options || 'tools' in options) throw new TypeError('Choose a single MCP access policy');
    const { catalog, ...config } = options;
    const server = buildServer<T>({ ...config, tools: catalog.tools });
    return {
      authorization: 'catalog' as const,
      handle(request: Request, context: C, approve?: Approval, challenge?: Challenge) {
        if (!context || typeof context !== 'object')
          return Promise.resolve(new Response('Forbidden', { status: 403 }));
        return server.handle(request, catalog.access(context, approve), challenge);
      },
    };
  }
  return buildServer(options);
}
function validAccess({ context, permissions, allowedTools }: {
  context: unknown;
  permissions?: readonly string[];
  allowedTools?: readonly string[];
}, bearer: boolean) {
  return !!context && typeof context === 'object' && (permissions === undefined
    ? !bearer && Array.isArray(allowedTools)
    : Array.isArray(permissions) && allowedTools === undefined);
}

// The adapter does not forward argument values in HTTP headers. Only visit
// schema nodes, preserving user property names, defaults and examples.
function inputSchema(parameters: object): Tool['inputSchema'] {
  const schema = structuredClone(parameters);
  function visit(node: unknown) {
    if (!node || typeof node !== 'object') return;
    Reflect.deleteProperty(node, 'x-mcp-header');
    for (const [key, child] of Object.entries(node)) {
      if (['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'].includes(key)) {
        Object.values(child ?? {}).forEach(visit);
      } else if (!['default', 'examples', 'example', 'const', 'enum'].includes(key)) {
        visit(child);
      }
    }
  }
  visit(schema);
  return schema as Tool['inputSchema'];
}

function buildServer<T extends PortableTools>(
  options: ServerOptions<T> & { auth?: McpAuth<ToolServices<T>> },
) {
  const { auth, timeZone } = options;
  if ('auth' in options && typeof auth?.authenticate !== 'function') throw new TypeError('Invalid MCP auth');
  const { name, version, maxResultBytes = 1048576 } = options;
  if (!Number.isSafeInteger(maxResultBytes) || maxResultBytes < 256)
    throw new RangeError('maxResultBytes must be at least 256');
  const { maxCallsPerSecond = 100 } = options;
  if (!Number.isSafeInteger(maxCallsPerSecond) || maxCallsPerSecond < 1)
    throw new RangeError('maxCallsPerSecond must be a positive safe integer');
  // Keep only the last N admissions, including concurrent and batched calls.
  const admitted: number[] = [];
  let oldest = 0;
  const origins = new Set(options.allowedOrigins);
  const catalog = bindTools(options.tools, { auth }).map(
    ({ name, description, kind, parameters, outputSchema, execute, permits }) => {
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(name)) throw new TypeError('Invalid MCP tool name: ' + name);
      const hints = options.annotations?.[name as keyof T & string];
      const tool: Tool = {
        name,
        description,
        inputSchema: inputSchema(parameters),
        outputSchema: publicSchema(outputSchema, kind === ToolKind.Action),
        annotations: { ...hints, readOnlyHint: kind !== ToolKind.Action },
      };
      return { tool, execute, permits, kind };
    },
  );

  const authorization = auth ? ('bearer' as const) : ('manual' as const);
  return {
    authorization,
    async handle(request: Request, supplied?: McpRequestOptions<T>, challenge?: Challenge): Promise<Response> {
      const origin = request.headers.get('origin');
      if (origin !== null && !origins.has(origin)) return new Response('Forbidden', { status: 403 });
      // When configured, only the authenticator may supply a grant.
      const access = auth ? await auth.authenticate(request) : supplied;
      if (access instanceof Response) return access;
      if (!access || !validAccess(access, !!auth)) return new Response('Forbidden', { status: 403 });
      const { context, consumeApproval } = access;
      const calendar = { timeZone, ...access.calendar };
      const permissions = access.permissions;
      const names = 'allowedTools' in access ? access.allowedTools : undefined;
      const grants = permissions && [...permissions];
      const visible = catalog.filter(
        ({ tool, permits }) =>
          permits(grants) && (!names || names.some((name: string) => name === tool.name)),
      );
      // A legacy batch can also contain a successful change. Never replace its result with a retry challenge.
      let operations = 0;
      let denied: string | undefined;
      const response = await createMcpHandler(() => {
        const server = new Server({ name, version }, { capabilities: { tools: {} } });
        server.setRequestHandler('tools/list', () => {
          operations++;
          return { tools: visible.map(({ tool }) => tool) };
        });
        server.setRequestHandler('tools/call', async ({ params }, { mcpReq }) => {
          operations++;
          // Never trust a prior listing. Only this authenticated request's catalog exists here.
          const operation = visible.find(({ tool }) => tool.name === params.name);
          if (!operation) {
            if (challenge && catalog.some(entry => entry.tool.name === params.name)) denied = params.name;
            throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown tool');
          }
          const responses = mcpReq.inputResponses;
          if (operation.kind === ToolKind.Action && (responses || mcpReq.droppedInputResponseKeys?.length) &&
              acceptedContent(responses, 'approval')?.recheck !== true)
            return failure('Approval check cancelled. No action taken.');
          const now = performance.now();
          if (admitted.length === maxCallsPerSecond && now - admitted[oldest]! < 1000)
            return failure('Tool call rate limit reached. Try again later.');
          admitted[oldest] = now;
          oldest = (oldest + 1) % maxCallsPerSecond;
          const abortSignal = AbortSignal.any([request.signal, mcpReq.signal]);
          let invalid: string[] | undefined;
          let dispatched = false;
          try {
            const value = await operation.execute(params.arguments ?? {}, {
              calendar,
              context,
              permissions: grants,
              consumeApproval,
              reauthorize: auth && (async () => {
                const current = await auth.authenticate(request);
                if (current instanceof Response || !validAccess(current, true) || !operation.permits(current.permissions))
                  throw new Error('Tool permission revoked');
              }),
              abortSignal,
              onActionStart: () => { dispatched = true; },
              onInvalidArguments: (fields) => {
                invalid = fields;
              },
            });
            abortSignal.throwIfAborted();
            // The client may request a recheck. Only the host can consume an approval.
            const envelope = mcpReq.envelope as Record<string, ClientCapabilities> | undefined;
            if (!responses && operation.kind === ToolKind.Action &&
                envelope?.[CLIENT_CAPABILITIES_META_KEY]?.elicitation?.form &&
                value && typeof value === 'object' && 'status' in value && value.status === 'confirmation_required') {
              return inputRequired({ inputRequests: {
                approval: inputRequired.elicit({
                  message: 'Review ' + operation.tool.name + ' in the app. Check again after approving there.',
                  requestedSchema: { type: 'object', properties: {
                    recheck: { type: 'boolean', title: 'Check for approval in the app' },
                  }, required: ['recheck'] },
                }),
              } });
            }
            const output = invalid
              ? failure(
                  invalid.length
                    ? 'Invalid arguments. Check ' + invalid.join(', ') + '.'
                    : 'Invalid arguments. Check the tool input schema.',
                )
              : result(value, !envelope);
            return bounded(
              server.projectCallToolResult(output, operation.tool.outputSchema),
              maxResultBytes,
              operation.kind === ToolKind.Action,
            );
          } catch {
            if (dispatched) {
              const unknown = result({ status: 'outcome_unknown' });
              unknown.content.unshift({ type: 'text', text: 'Action outcome unknown. Check the operation status before retrying.' });
              return { ...unknown, isError: true };
            }
            return failure(abortSignal.aborted ? 'Tool call cancelled.' : 'Tool execution failed.');
          }
        });
        return server;
      }).fetch(request);
      if (operations === 1 && denied && challenge) {
        const stepUp = await challenge(denied);
        if (stepUp) {
          await response.body?.cancel();
          return stepUp;
        }
      }
      return response;
    },
  };
}
