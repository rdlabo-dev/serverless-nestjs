import type { Entry, PackedTurns } from '../context/history.js';
import { packEntries, packTurns, unpackTurns } from '../context/history.js';
import { runTurn } from '../loop/turn.js';
import type { Item, TurnOptions, TurnTool } from '../loop/turn.js';

// The policies an assistant carries across sessions: how new user text and a
// finished reply become entries, and (optionally) how entries pack under a
// budget for transport or model input. An encode callback returning undefined
// appends nothing; without encode.user the raw text is appended as-is.
export interface AssistantOptions<T extends object, Reply> {
  /** How utterances and replies become stored entries; returning `undefined` appends nothing. */
  encode?: {
    user?(text: string): Entry<T> | undefined;
    reply?(reply: Reply): Entry<T> | undefined;
  };
  /** How entries pack under a byte budget for transport or model input. */
  pack?: {
    maxTextLength: number;
    startsTurn(text: string, entry: Entry<T>, previous: Entry<T> | undefined): boolean;
    tailEntry?(text: string): boolean;
    measure?(text: string, entry: Entry<T>): number;
  };
}

export interface Session<T extends object, Reply> {
  // The restored conversation — entries the app persists between sends.
  readonly entries: readonly Entry<T>[];
  // The latest turn's trajectory: every call, output and answer, in order.
  // Emptied at the start of each send.
  readonly items: readonly Item[];
  // The current entries encoded into the {messages, observations} envelope.
  state(): PackedTurns<T>;
  // Entries packed under a budget; requires the pack policy.
  pack(budget: number): PackedTurns<T>;
  // One utterance: append the user entry (when text is given), run the turn,
  // and append the reply through the encode policy. Sends are serialized —
  // a second utterance waits for the running turn so entries and the
  // trajectory stay ordered. The trajectory belongs to the session — the
  // turn options never carry their own items.
  send<Context, Query extends { tools: readonly TurnTool<Context, Reply>[] }>(
    text: string | undefined,
    turn: Omit<TurnOptions<Context, Reply, Query>, 'items'>,
  ): Promise<Reply>;
}

// A session restored from storage or opened fresh. `state` accepts either the
// packed envelope or a raw entry list.
export function openSession<T extends object, Reply>(
  assistant: AssistantOptions<T, Reply>,
  state?: PackedTurns<T> | readonly Entry<T>[],
): Session<T, Reply> {
  const entries: Entry<T>[] = state === undefined ? [] : 'messages' in state ? [...unpackTurns(state)] : [...state];
  let items: Item[] = [];
  function pack(budget: number): PackedTurns<T> {
    if (!assistant.pack) {
      throw new Error('openSession.pack requires the pack policy');
    }
    return packTurns(entries, budget, assistant.pack);
  }
  let queued: Promise<unknown> = Promise.resolve();
  const send: Session<T, Reply>['send'] = (text, turn) => {
    const next = queued.then(async (): Promise<Reply> => {
      if (text !== undefined) {
        if (!assistant.encode?.user) {
          entries.push(text);
        } else {
          const entry = assistant.encode.user(text);
          if (entry !== undefined) {
            entries.push(entry);
          }
        }
      }
      items = [];
      const reply = (await runTurn({ ...turn, items })) as Reply;
      const entry = assistant.encode?.reply?.(reply);
      if (entry !== undefined) {
        entries.push(entry);
      }
      return reply;
    });
    queued = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
  return {
    entries,
    get items() {
      return items;
    },
    state: () => packEntries(entries),
    pack,
    send,
  };
}

// An assistant is the durable config: persistence shapes and the pack policy.
// Everything that varies per utterance is a send option.
export function createAssistant<T extends object, Reply>(options: AssistantOptions<T, Reply>) {
  return {
    open(state?: PackedTurns<T> | readonly Entry<T>[]): Session<T, Reply> {
      return openSession(options, state);
    },
  };
}
