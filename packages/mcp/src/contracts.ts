import type { CalendarOptions, PortableTools, ToolOperation, ToolPreview, ToolServices } from '@agent-inside/core/tools';

export type ProtectedTools = Record<string, ToolOperation<never, true>>;
export interface ServerOptions<T extends PortableTools> {
  name: string;
  version: string;
  timeZone?: string;
  /** UTF-8 bytes of a single serialized CallToolResult. Minimum 256. */
  maxResultBytes?: number;
  /** Rolling one-second limit across tools on this server instance. Default 100. */
  maxCallsPerSecond?: number;
  tools: T;
  annotations?: Partial<
    Record<keyof NoInfer<T> & string, { destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }>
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
  authenticate(
    request: Request,
  ): Promise<(RequestAccess<C> & { permissions: readonly string[] }) | Response>;
}
export type AuthenticatedMcpServerOptions<T extends ProtectedTools> = ServerOptions<T> & {
  auth: McpAuth<ToolServices<NoInfer<T>>>;
};

// A manual name list can only select operations without declared permissions.
type ManualNames<T> = {
  [K in keyof T]: T[K] extends ToolOperation<never, false> ? K : never;
}[keyof T] &
  string;
export type McpRequestOptions<T extends PortableTools> = RequestAccess<ToolServices<T>> & (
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
  handle(request: Request, options: McpRequestOptions<T>): Promise<Response>;
}
export interface AuthenticatedMcpServer {
  readonly authorization: 'bearer';
  handle(request: Request): Promise<Response>;
}
