import type { CalendarOptions, PortableTools, ToolOperation, ToolServices } from '@agent-inside/core/tools';

export type ProtectedTools = Record<string, ToolOperation<never, true>>;
export interface ServerOptions<T extends PortableTools> {
  name: string;
  version: string;
  timeZone?: string;
  /** Suggest this visible read after a failed lookup or before dispatch. */
  recoveryTool?: keyof T & string;
  /** UTF-8 bytes of a single serialized CallToolResult. Minimum 256. */
  maxResultBytes?: number;
  tools: T;
  annotations?: Partial<
    Record<keyof NoInfer<T> & string, { destructiveHint?: boolean; idempotentHint?: boolean; openWorldHint?: boolean }>
  >;
  /** Exact browser origins. Requests without an Origin header are also accepted. */
  allowedOrigins?: readonly string[];
}

export type McpServerOptions<T extends PortableTools> = ServerOptions<T> & { auth?: never };
export interface McpAuth<C extends object> {
  isPermission?(value: string): boolean;
  authenticate(
    request: Request,
  ): Promise<{ calendar?: CalendarOptions; context: C; permissions: readonly string[] } | Response>;
}
export type AuthenticatedMcpServerOptions<T extends ProtectedTools> = ServerOptions<T> & {
  auth: McpAuth<ToolServices<NoInfer<T>>>;
};

// A manual name list can only select operations without declared permissions.
type ManualNames<T> = {
  [K in keyof T]: T[K] extends ToolOperation<never, false> ? K : never;
}[keyof T] &
  string;
export type McpRequestOptions<T extends PortableTools> = { calendar?: CalendarOptions; context: ToolServices<T> } & (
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
