import type { PortableTools, ToolPreview, ToolServices } from '@agent-inside/core/portable';

type Icon = { src: string; mimeType?: string; sizes?: string[]; theme?: 'light' | 'dark' };

interface ServerInfo {
  name: string;
  version: string;
  /** Public MCP server information shown to clients. */
  title?: string;
  description?: string;
  icons?: Icon[];
  websiteUrl?: string;
}

// Keep the SDK's Node stream declarations out of browser-only type consumers.
interface SdkServer {
  readonly server: {
    /** Read the capabilities advertised by the connected server. */
    getCapabilities(): object;
  };
  /** Release the SDK server after the request completes. */
  close(): Promise<void>;
}
export interface ServerOptions<T extends PortableTools> extends ServerInfo {
  /** Build a fresh official McpServer for each authorized HTTP request. */
  sdk?(
    info: ServerInfo,
    access: {
      context: ToolServices<NoInfer<T>>;
    },
  ): SdkServer;
  /** Maximum entries per page of tools, resources, templates or prompts. */
  pageSize?: number;
  /** UTF-8 bytes of a single serialized CallToolResult. Minimum 256. */
  maxResultBytes?: number;
  /** Rolling one-second limit across tools on this server instance. Default 100. */
  maxCallsPerSecond?: number;
  tools: T;
  /** Public tools/list metadata by tool name. Only hints go inside MCP annotations. */
  annotations?: Partial<
    Record<
      keyof NoInfer<T> & string,
      {
        title?: string;
        destructiveHint?: boolean;
        idempotentHint?: boolean;
        openWorldHint?: boolean;
        icons?: Icon[];
        _meta?: Record<string, unknown>;
      }
    >
  >;
  /** Exact browser origins. Requests without an Origin header are also accepted. */
  allowedOrigins?: readonly string[];
}

/** Configures portable tools for a host that supplies trusted access on each request or SDK registration. */
export type McpServerOptions<T extends PortableTools> = ServerOptions<T> & { auth?: never };
interface RequestAccess<C> {
  context: C;
  /** Match this principal's exact, unexpired approval once and return its business idempotency key. */
  consumeApproval?: null | ((name: string, input: unknown, preview: ToolPreview) => Promise<string | undefined>);
}
/**
 * Resolves bearer credentials to a tool context or an HTTP response.
 * Change `accessVersion` whenever effective access changes.
 */
export interface McpAuth<C extends object> {
  /** Resolve MCP request credentials or return an authentication response. */
  authenticate(request: Request): Promise<(RequestAccess<C> & { scopes?: never; accessVersion: string }) | Response>;
}
/** Configures an HTTP MCP server with an authenticator that resolves access from each request. */
export type AuthenticatedMcpServerOptions<T extends PortableTools> = ServerOptions<T> & {
  auth: McpAuth<ToolServices<NoInfer<T>>>;
};

/** Supplies trusted tool context and approval handling. Set `consumeApproval` to null to hide actions. */
export type McpRequestOptions<T extends PortableTools> = RequestAccess<ToolServices<T>>;

type AccessOptions<T extends PortableTools, A> = A &
  Record<Exclude<A extends unknown ? keyof A : never, keyof McpRequestOptions<T>>, never>;

/** Handles requests or registers tools on a fresh SDK server using access supplied by the host. */
export interface McpServer<T extends PortableTools> {
  readonly authorization: 'manual';
  /** Attach to a fresh official McpServer before connecting an SDK transport. */
  register<S extends SdkServer, A extends McpRequestOptions<T> = McpRequestOptions<T>>(
    sdk: S,
    access: AccessOptions<T, A>,
  ): S;
  /** Handle an MCP request with caller-provided access. */
  handle<A extends McpRequestOptions<T>>(
    request: Request,
    options: AccessOptions<T, A>,
    challenge?: (tool: PortableTools[string]) => Promise<Response | undefined>,
  ): Promise<Response>;
}
/** Handles HTTP requests using the configured bearer authenticator to determine tool access. */
export interface AuthenticatedMcpServer {
  readonly authorization: 'bearer';
  /** Authenticate and handle an MCP request. */
  handle(request: Request): Promise<Response>;
}
