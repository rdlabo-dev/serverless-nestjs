import type { PortableRead } from './registry.js';
import type { Evidence } from './evidence.js';

export class DraftRead<
  C extends object,
  Source extends PortableRead<C, object | string> = PortableRead<C, object | string>,
> {
  constructor(
    readonly source: Source,
    readonly instructions: string,
    readonly includeQuestion?: boolean,
  ) {}
}

/** Draft a screen reply from a portable read without changing its public result. */
export function draftReply<
  C extends object,
  V extends object | string = object | string,
  Protected extends boolean = boolean,
>(
  source: PortableRead<C, V, Protected>,
  { instructions, includeQuestion }: { instructions: string; includeQuestion?: boolean },
) {
  return new DraftRead<C, typeof source>(source, instructions, includeQuestion);
}

export class FormattedRead<C extends object, R, Source extends PortableRead<C, unknown> = PortableRead<C, unknown>> {
  constructor(
    readonly source: Source,
    readonly format: (value: unknown, context: C) => R,
  ) {}
}

/** Keep chat-specific rendering outside the operation shared with MCP. */
export function formatReply<C extends object, Value, R extends object, Protected extends boolean>(
  source: PortableRead<C, Value, Protected>,
  format: (value: NoInfer<Value>, context: C) => R,
) {
  return new FormattedRead<C, R, typeof source>(source, (value, context) => format(value as Value, context));
}

export type ReadResult<R> = R | Evidence<R> | string | null | undefined;
export type ChatRead<C extends object, R> = PortableRead<C, ReadResult<R>> | DraftRead<C> | FormattedRead<C, R>;
