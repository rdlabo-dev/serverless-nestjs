import type { CalendarOptions, PortableTools, ToolOperation, ToolPreview, ToolServices } from '@agent-inside/core';

type Icon = { src: string; mimeType?: string; sizes?: string[]; theme?: 'light' | 'dark' };

export type ProtectedTools = Record<string, ToolOperation<never, true>>;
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
      permissions?: readonly string[];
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
  isPermission?(value: string): boolean;
  authenticate(request: Request): Promise<(RequestAccess<C> & { permissions: readonly string[] }) | Response>;
}
export type AuthenticatedMcpServerOptions<T extends ProtectedTools> = ServerOptions<T> & {
  auth: McpAuth<ToolServices<NoInfer<T>>>;
};

// A manual name list can only select operations without declared permissions.
type ManualNames<T> = {
  [K in keyof T]: T[K] extends ToolOperation<never, false> ? K : never;
}[keyof T] &
  string;
export type McpRequestOptions<T extends PortableTools> = RequestAccess<ToolServices<T>> &
  (
    | (keyof T extends never
        ? { allowedTools: readonly never[]; permissions?: never }
        : T extends ProtectedTools
          ? never
          : { allowedTools: readonly ManualNames<T>[]; permissions?: never })
    | (T extends Record<string, ToolOperation<never, false>>
        ? never
        : { permissions: readonly string[]; allowedTools?: never })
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
