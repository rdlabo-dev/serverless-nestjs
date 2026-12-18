import type { CalendarOptions, PortableTools, ToolPreview, ToolServices } from '@agent-inside/core';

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
  readonly server: { getCapabilities(): object };
  close(): Promise<void>;
}
export interface ServerOptions<T extends PortableTools> extends ServerInfo {
  /** Build a fresh official McpServer for each authorized HTTP request. */
  sdk?(
    info: ServerInfo,
    access: {
      context: ToolServices<NoInfer<T>>;
      scopes?: readonly string[];
      allowedTools: readonly string[];
    },
  ): SdkServer;
  /** Maximum entries per page of tools, resources, templates or prompts. */
  pageSize?: number;
  timeZone?: string;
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

export type McpServerOptions<T extends PortableTools> = ServerOptions<T> & { auth?: never };
interface RequestAccess<C> {
  calendar?: CalendarOptions;
  context: C;
  /** Match this principal's exact, unexpired approval once and return its business idempotency key. */
  consumeApproval?: (name: string, input: unknown, preview: ToolPreview) => Promise<string | undefined>;
}
export interface McpAuth<C extends object> {
  authenticate(
    request: Request,
  ): Promise<(RequestAccess<C> & { scopes: readonly string[]; accessVersion: string }) | Response>;
}
export type AuthenticatedMcpServerOptions<T extends PortableTools> = ServerOptions<T> & {
  auth: McpAuth<ToolServices<NoInfer<T>>>;
};

export type McpRequestOptions<T extends PortableTools> = RequestAccess<ToolServices<T>> &
  (
    | { allowedTools: readonly (keyof T & string)[]; scopes?: never }
    | { scopes: readonly string[]; allowedTools?: never }
  );

export interface McpServer<T extends PortableTools> {
  readonly authorization: 'manual';
  /** Attach to a fresh official McpServer before connecting an SDK transport. */
  register<S extends SdkServer>(sdk: S, access: McpRequestOptions<T>): S;
  handle(request: Request, options: McpRequestOptions<T>): Promise<Response>;
}
export interface AuthenticatedMcpServer {
  readonly authorization: 'bearer';
  handle(request: Request): Promise<Response>;
}
