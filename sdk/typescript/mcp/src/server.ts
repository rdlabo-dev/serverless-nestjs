import { z } from 'zod';
import { ToolKind, type PortableTools, type ScopedCatalog, type ToolServices } from '@agent-inside/core';
import { bindTools } from '@agent-inside/core/tools';
import type {
  AuthenticatedMcpServer,
  AuthenticatedMcpServerOptions,
  McpAuth,
  McpRequestOptions,
  McpServer,
  McpServerOptions,
  ServerOptions,
} from './types/server.js';
import {
  acceptedContent,
  inputRequired,
  CLIENT_CAPABILITIES_META_KEY,
  type ClientCapabilities,
  createMcpHandler,
  ProtocolError,
  ProtocolErrorCode,
  McpServer as SdkServer,
  isSpecType,
  type Tool,
  type ServerContext,
} from '@modelcontextprotocol/server';
import { bounded, failure, outputValidator, publicSchema, result } from './result.js';

type CatalogOptions<T extends PortableTools, C extends object> = Omit<ServerOptions<T>, 'tools'> & {
  auth?: never;
  tools?: never;
  catalog: {
    inspect: ScopedCatalog<C>['inspect'];
    tools: T;
    access: (context: C, approve?: Approval) => McpRequestOptions<T>;
  };
};
type Challenge = (tool: string) => Promise<Response | undefined>;
type Approval = (name: string, input: unknown, description: string) => Promise<string | undefined>;
type CatalogServer<C> = {
  readonly authorization: 'catalog';
  handle: (request: Request, context: C, approve?: Approval, challenge?: Challenge) => Promise<Response>;
};
export function createMcpServer<T extends PortableTools, C extends object>(
  options: CatalogOptions<T, C>,
): CatalogServer<C>;
export function createMcpServer<T extends PortableTools>(
  options: AuthenticatedMcpServerOptions<T>,
): AuthenticatedMcpServer;
export function createMcpServer<T extends PortableTools>(options: McpServerOptions<T>): McpServer<T>;
export function createMcpServer<T extends PortableTools, C extends object>(
  options: (ServerOptions<T> & { auth?: McpAuth<ToolServices<T>> }) | CatalogOptions<T, C>,
): McpServer<T> | AuthenticatedMcpServer | CatalogServer<C> {
  if ('catalog' in options) {
    if ('auth' in options || 'tools' in options) throw new TypeError('Choose a single MCP access policy');
    const { catalog, ...config } = options;
    const server = buildServer<T>({ ...config, tools: catalog.tools });
    return {
      authorization: 'catalog' as const,
      handle(request: Request, context: C, approve?: Approval, challenge?: Challenge) {
        if (!context || typeof context !== 'object') return Promise.resolve(new Response('Forbidden', { status: 403 }));
        return server.handle(
          request,
          catalog.access(context, approve),
          challenge &&
            (async name => {
              const entry = catalog.inspect(context, !!approve).find(item => item.rule.name === name);
              if (entry?.visible && entry.missingScopes?.length) return challenge(name);
            }),
        );
      },
    };
  }
  return buildServer(options);
}
function validAccess(
  access: { context: unknown; scopes?: readonly string[]; accessVersion?: string },
  bearer: boolean,
) {
  const { context, scopes } = access;
  if (!context || typeof context !== 'object' || 'allowedTools' in access || 'permissions' in access) return false;
  if (scopes === undefined) return !bearer && !('scopes' in access);
  return (
    Array.isArray(scopes) && (!bearer || (typeof access.accessVersion === 'string' && !!access.accessVersion.trim()))
  );
}

// Visit schema nodes without interpreting user property names or example data.
function mapSchema<T extends object>(source: T, apply: (node: Record<string, unknown>, property: boolean) => void): T {
  const schema = structuredClone(source);
  function visit(node: unknown, reachable = false) {
    if (!node || typeof node !== 'object') return;
    apply(node as Record<string, unknown>, reachable && node !== schema);
    for (const [key, child] of Object.entries(node)) {
      if (['properties', 'patternProperties', 'dependentSchemas', '$defs', 'definitions'].includes(key)) {
        const direct = reachable && key === 'properties';
        for (const field of Object.values(child ?? {})) visit(field, direct);
      } else if (!['default', 'examples', 'example', 'const', 'enum'].includes(key)) {
        visit(child);
      }
    }
  }
  visit(schema, true);
  return schema;
}

function paginate(sdk: SdkServer, size: number) {
  for (const [method, field] of [
    ['tools/list', 'tools'],
    ['resources/list', 'resources'],
    ['resources/templates/list', 'resourceTemplates'],
    ['prompts/list', 'prompts'],
  ] as const) {
    sdk.server.use(method, async (request, ctx, next) => {
      const result = await next(request, ctx);
      const items = result[field];
      if (!Array.isArray(items)) return result;
      const cursor = request.params?.cursor;
      const offset = typeof cursor === 'string' ? Number(cursor) : 0;
      if (
        cursor !== undefined &&
        (!Number.isSafeInteger(offset) ||
          offset <= 0 ||
          offset >= items.length ||
          offset % size ||
          String(offset) !== cursor)
      )
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Invalid cursor');
      const end = offset + size;
      return {
        ...result,
        [field]: items.slice(offset, end),
        nextCursor: end < items.length ? String(end) : undefined,
      };
    });
  }
}

function buildServer<T extends PortableTools>(options: ServerOptions<T> & { auth?: McpAuth<ToolServices<T>> }) {
  const { auth, timeZone, pageSize, sdk: factory } = options;
  if (pageSize !== undefined && (!Number.isSafeInteger(pageSize) || pageSize < 1))
    throw new RangeError('pageSize must be a positive safe integer');
  if ('auth' in options && typeof auth?.authenticate !== 'function') throw new TypeError('Invalid MCP auth');
  const { name, version, title, description, icons, websiteUrl, maxResultBytes = 1048576 } = options;
  const serverInfo = { name, version, title, description, icons, websiteUrl };
  if (!isSpecType.Implementation(serverInfo)) throw new TypeError('Invalid MCP server information');
  if (factory !== undefined && typeof factory !== 'function') throw new TypeError('Invalid MCP server factory');
  if (!Number.isSafeInteger(maxResultBytes) || maxResultBytes < 256)
    throw new RangeError('maxResultBytes must be at least 256');
  const { maxCallsPerSecond = 100 } = options;
  if (!Number.isSafeInteger(maxCallsPerSecond) || maxCallsPerSecond < 1)
    throw new RangeError('maxCallsPerSecond must be a positive safe integer');
  // Keep only the last N admissions, including concurrent and batched calls.
  const admitted: number[] = [];
  let oldest = 0;
  const origins = new Set(options.allowedOrigins);
  const catalog = bindTools(options.tools, { authenticated: true }).map(
    ({ name, title, description, describe, kind, parameters, outputSchema, execute, scopes, enabled }) => {
      if (!/^[A-Za-z0-9._-]{1,128}$/.test(name)) throw new TypeError('Invalid MCP tool name: ' + name);
      const annotations = options.annotations?.[name as keyof T & string];
      if (annotations === null) throw new TypeError('Invalid MCP annotations: ' + name);
      const { icons, _meta, ...hints } = annotations ?? {};
      const action = kind === ToolKind.Action;
      const shape = publicSchema(outputSchema, action);
      let portable = true;
      const schema =
        shape &&
        mapSchema(shape, node => {
          if (typeof node.multipleOf !== 'number') return;
          // SDK validators disagree on decimal divisors. For whole divisors the
          // equivalent integer type prevents tolerance from admitting fractions.
          if (!Number.isSafeInteger(node.multipleOf)) portable = false;
          else if (node.type === 'number') node.type = 'integer';
          else if (node.type !== 'integer') portable = false;
        });
      const headers = new Set<string>();
      const inputSchema = mapSchema(parameters, (node, property) => {
        if (!('x-mcp-header' in node)) return;
        const header = node['x-mcp-header'];
        const error = (reason: string) => new TypeError('Invalid x-mcp-header on ' + name + ' (' + reason + ')');
        if (!property) throw error('expected a direct or nested object property');
        if (typeof header !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(header))
          throw error('expected an HTTP field-name token');
        if (node.type !== 'string' && node.type !== 'integer' && node.type !== 'boolean')
          throw error('expected string, integer or boolean');
        if (headers.has(header.toLowerCase())) throw error('duplicate header name');
        if (Object.hasOwn(Object.prototype, name)) throw error('name reserved by the SDK tool registry');
        headers.add(header.toLowerCase());
      }) as Tool['inputSchema'];
      const tool: Tool = {
        name,
        title,
        icons,
        _meta,
        description,
        inputSchema,
        outputSchema: portable ? schema : undefined,
        annotations: { ...hints, readOnlyHint: kind !== ToolKind.Action },
      };
      if (!isSpecType.Tool(tool)) throw new TypeError('Invalid MCP tool definition: ' + name);
      // Core owns argument validation and transforms. The SDK needs the wire
      // shape for its HTTP header checks before it invokes the callback.
      const input = headers.size ? z.unknown().meta(inputSchema) : undefined;
      return { tool, describe, input, execute, scopes, enabled, action, validate: outputValidator(schema) };
    },
  );

  function attach(
    access: McpRequestOptions<T> | Exclude<Awaited<ReturnType<McpAuth<ToolServices<T>>['authenticate']>>, Response>,
    request?: Request,
    batch?: { operations: number; denied?: string },
    target?: SdkServer,
  ) {
    const { context, consumeApproval } = access;
    const calendar = { timeZone, ...access.calendar };
    const scopes = access.scopes;

    const version = 'accessVersion' in access ? access.accessVersion : undefined;
    function inScope(entry: (typeof catalog)[number], granted: readonly string[]) {
      return entry.scopes?.every(scope => granted.includes(scope)) === true;
    }
    const permitted = catalog.filter(
      entry => (scopes ? inScope(entry, scopes) : !entry.scopes) && entry.enabled(context),
    );
    const offered = new Set(permitted.map(entry => entry.tool.name));
    const visible = permitted.map(entry =>
      entry.describe ? { ...entry, tool: { ...entry.tool, description: entry.describe(offered) } } : entry,
    );
    const sdk =
      target ??
      (factory
        ? factory(structuredClone(serverInfo), {
            context,
            scopes: scopes?.slice(),
          })
        : new SdkServer(serverInfo));
    if (!(sdk instanceof SdkServer)) throw new TypeError('Expected an official MCP SDK McpServer');
    const { server } = sdk;
    server.assertCanSetRequestHandler('tools/list');
    server.assertCanSetRequestHandler('tools/call');
    const capabilities = server.getCapabilities();
    // A request-local HTTP handler has no shared change bus. SDK transports
    // registered by the host own their subscriptions and capability flags.
    server.registerCapabilities({
      tools: { listChanged: !request && !!capabilities.tools?.listChanged },
      ...(request && capabilities.resources && { resources: { listChanged: false, subscribe: false } }),
      ...(request && capabilities.prompts && { prompts: { listChanged: false } }),
    });
    function lookup(name: unknown) {
      if (batch) batch.operations++;
      const operation = visible.find(({ tool }) => tool.name === name);
      if (!operation) {
        if (batch && typeof name === 'string' && catalog.some(entry => entry.tool.name === name)) batch.denied = name;
        throw new ProtocolError(ProtocolErrorCode.InvalidParams, 'Unknown tool');
      }
      return operation;
    }
    async function invoke(operation: (typeof visible)[number], args: unknown, { mcpReq }: ServerContext) {
      const { action } = operation;
      const responses = mcpReq.inputResponses;
      if (
        action &&
        (responses || mcpReq.droppedInputResponseKeys?.length) &&
        acceptedContent(responses, 'approval')?.recheck !== true
      )
        return failure('Approval check cancelled. No action taken.');
      const now = performance.now();
      if (admitted.length === maxCallsPerSecond && now - admitted[oldest]! < 1000)
        return failure('Tool call rate limit reached. Try again later.');
      admitted[oldest] = now;
      oldest = (oldest + 1) % maxCallsPerSecond;
      const abortSignal = request ? AbortSignal.any([request.signal, mcpReq.signal]) : mcpReq.signal;
      const label = operation.tool.title ?? operation.tool.annotations?.title ?? operation.tool.name;
      const progressToken = mcpReq._meta?.progressToken;
      let progress = 0;
      let active = true;
      let invalid: string[] | undefined;
      let dispatched = false;
      try {
        const value = await operation.execute(args, {
          calendar,
          context,

          consumeApproval,
          reauthorize:
            auth &&
            request &&
            (async () => {
              const current = await auth.authenticate(request);
              if (
                current instanceof Response ||
                !validAccess(current, true) ||
                current.accessVersion !== version ||
                !inScope(operation, current.scopes) ||
                !operation.enabled(current.context)
              )
                throw new Error('Tool permission revoked');
            }),
          abortSignal,
          // Screen details can be private. Only report the public label to MCP.
          progress:
            progressToken === undefined
              ? undefined
              : async () => {
                  if (!active || abortSignal.aborted) return;
                  await mcpReq
                    .notify({
                      method: 'notifications/progress',
                      params: { progressToken, progress: ++progress, message: label },
                    })
                    .catch(() => {});
                },
          onActionStart() {
            dispatched = true;
          },
          onInvalidArguments(fields) {
            invalid = fields;
          },
        });
        abortSignal.throwIfAborted();
        if (action && value && typeof value === 'object' && 'status' in value && value.status === 'not_executed')
          return failure('Action was not executed. Submit a new request to proceed.');
        // The client may request a recheck. Only the host can consume an approval.
        const envelope = mcpReq.envelope as Record<string, ClientCapabilities> | undefined;
        if (
          !responses &&
          action &&
          envelope?.[CLIENT_CAPABILITIES_META_KEY]?.elicitation?.form &&
          value &&
          typeof value === 'object' &&
          'status' in value &&
          value.status === 'confirmation_required'
        ) {
          return inputRequired({
            inputRequests: {
              approval: inputRequired.elicit({
                message: 'Review ' + label + ' in the app. Check again after approving there.',
                requestedSchema: {
                  type: 'object',
                  properties: {
                    recheck: { type: 'boolean', title: 'Check for approval in the app' },
                  },
                  required: ['recheck'],
                },
              }),
            },
          });
        }
        const output = invalid
          ? failure(
              invalid.length
                ? 'Invalid arguments. Check ' + invalid.join(', ') + '.'
                : 'Invalid arguments. Check the tool input schema.',
            )
          : result(value, !envelope, operation.validate, action);
        return bounded(server.projectCallToolResult(output, operation.tool.outputSchema), maxResultBytes, action);
      } catch {
        if (dispatched) {
          const unknown = result({ status: 'outcome_unknown' });
          unknown.content.unshift({
            type: 'text',
            text: 'Action outcome unknown. Check the operation status before retrying.',
          });
          return { ...unknown, isError: true };
        }
        return failure(abortSignal.aborted ? 'Tool call cancelled.' : 'Tool execution failed.');
      } finally {
        active = false;
      }
    }
    // Register header schemas for the SDK's pre-dispatch Mcp-Param checks.
    // Use one terminal handler so all tools pass through host middleware.
    for (const operation of visible) {
      if (!operation.input) continue;
      const { name, description } = operation.tool;
      sdk.registerTool(name, { description, inputSchema: operation.input }, (args, ctx) =>
        invoke(operation, args, ctx),
      );
    }
    server.setRequestHandler('tools/call', ({ params }, ctx) =>
      invoke(lookup(params.name), params.arguments ?? {}, ctx),
    );
    server.setRequestHandler('tools/list', () => {
      if (batch) batch.operations++;
      return { tools: visible.map(({ tool }) => tool) };
    });
    if (pageSize) paginate(sdk, pageSize);
    return sdk;
  }

  async function handle(request: Request, supplied?: McpRequestOptions<T>, challenge?: Challenge): Promise<Response> {
    const origin = request.headers.get('origin');
    if (origin !== null && !origins.has(origin)) return new Response('Forbidden', { status: 403 });
    // When configured, only the authenticator may supply a grant.
    const access = auth ? await auth.authenticate(request) : supplied;
    if (access instanceof Response) return access;
    if (!access || !validAccess(access, !!auth)) return new Response('Forbidden', { status: 403 });
    // A batch may already contain a successful write. Never replace it with a retry challenge.
    const batch = challenge ? { operations: 0, denied: undefined as string | undefined } : undefined;
    const response = await createMcpHandler(() => attach(access, request, batch)).fetch(request);
    if (batch?.operations === 1 && batch.denied && challenge) {
      const stepUp = await challenge(batch.denied);
      if (stepUp) {
        await response.body?.cancel();
        return stepUp;
      }
    }
    return response;
  }
  if (auth) return { authorization: 'bearer' as const, handle };
  const register: McpServer<T>['register'] = (sdk, access) => {
    if (!(sdk instanceof SdkServer)) throw new TypeError('Expected an official MCP SDK McpServer');
    if (!access || !validAccess(access, false)) throw new TypeError('Expected a manual MCP grant');
    attach(access, undefined, undefined, sdk);
    return sdk;
  };
  return { authorization: 'manual' as const, handle, register };
}
