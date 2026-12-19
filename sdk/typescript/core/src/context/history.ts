// A context field named `turn` is reserved for the envelope's message index;
// it cannot be expressed as observation context.
/** A message with optional context. The envelope reserves the turn index. */
export type Entry<T> = string | { text: string; context: Omit<T, 'turn'> };

// The packed request body this module owns: messages is the retained dialogue
// and observations carries the non-string context reindexed to that slice.
// `budget` measures the UTF-8 bytes of this object serialized as JSON.
/** Retained messages and observations indexed relative to those messages. */
export interface PackedTurns<T extends object> {
  messages: string[];
  /** Each message index may have at most one observation. */
  observations?: ({ turn: number } & Omit<T, 'turn'>)[];
}

const encoder = new TextEncoder();

function digitLength(value: number) {
  if (value < 10) return 1;
  if (value < 100) return 2;
  if (value < 1000) return 3;
  return String(value).length;
}

// Budgets serialized UTF-8, retaining whole turns and their reindexed observations.
// `measure` prices one truncated entry; the default counts the entry's JSON
// serialization as an element of messages. A different unit (tokens, a
// provider-specific encoding) keeps the same whole-turn retention. The packed
// result is always re-serialized and checked against the budget; when the
// estimate underprices an entry, observations are dropped first.
/** Retain whole turns and reindex observations within a serialized byte budget. */
export function packTurns<T extends object>(
  history: readonly Entry<T>[],
  budget: number,
  policy: {
    maxTextLength: number;
    startsTurn(text: string, entry: Entry<T>, previous: Entry<T> | undefined): boolean;
    // Adjacent archived turns are one evidence group under the final bound.
    archived?(entry: Entry<T>, index: number): boolean;
    // Entries matching this predicate may be retained greedily from
    // the tail when the newest turn overflows its budget.
    tailEntry?(text: string): boolean;
    measure?: (text: string, entry: Entry<T>) => number;
  },
): PackedTurns<T> {
  const requested = budget;
  // With the default byte measure the serialized envelope must fit `budget`;
  // a custom measure defines its own unit and its own bound.
  const defaultMeasure = policy.measure === undefined;
  // The serialized envelope must fit the original budget: observations go
  // first, then messages from the `drop` side until it does. The greedy path
  // drops the oldest kept context; the fallback drops the newest tail
  // entries so the request survives.
  function bound(packed: PackedTurns<T>, drop: 'oldest' | 'newest' = 'oldest'): PackedTurns<T> {
    if (!defaultMeasure) {
      return packed;
    }
    let result = packed;
    const fits = (messages: string[]) => encoder.encode(JSON.stringify({ ...result, messages })).length <= requested;
    if (fits(result.messages)) return result;
    if (result.observations) {
      result = { messages: result.messages };
      if (fits(result.messages)) return result;
    }
    const { messages } = result;
    if (messages.length === 0) return result;
    let low = 0;
    let high = messages.length - 1;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      const slice = drop === 'newest' ? messages.slice(0, mid) : messages.slice(messages.length - mid);
      if (fits(slice)) {
        low = mid;
      } else {
        high = mid - 1;
      }
    }
    const retained = drop === 'newest' ? messages.slice(0, low) : messages.slice(messages.length - low);
    return { ...result, messages: retained };
  }
  const envelopeBase = encoder.encode('{"messages":[]}').length;
  if (defaultMeasure) {
    if (budget < envelopeBase) {
      throw new RangeError(`packTurns requires a budget of at least ${envelopeBase} bytes`);
    }
    budget -= envelopeBase;
  }
  const entries = history.map(entry => (typeof entry === 'string' ? entry : entry.text).slice(0, policy.maxTextLength));
  const measure = policy.measure ?? ((entry: string) => encoder.encode(JSON.stringify(entry)).length + 1);
  // Prices one observation payload in the active unit — the serialized
  // context including its `turn` index, whose digit length changes when
  // older turns are prepended in front of it.
  function obsPayloadPrice(entry: Exclude<Entry<T>, string>, turn: number) {
    const payload = JSON.stringify({ ...entry.context, turn });
    return defaultMeasure ? encoder.encode(payload).length : measure(payload, entry);
  }
  function obsShiftDelta(entry: Exclude<Entry<T>, string>, from: number, to: number) {
    return (
      // A custom serializer can use the reindexed turn to change the entire payload.
      defaultMeasure && !Object.hasOwn(entry.context, 'toJSON')
        ? digitLength(to) - digitLength(from)
        : obsPayloadPrice(entry, to) - obsPayloadPrice(entry, from)
    );
  }
  // The byte measure also pays the `,"observations":[...]` key once and one
  // element delimiter per extra observation; a custom measure prices the
  // payload the same way it prices entries, so a turn's cost stays in one
  // unit.
  const obsPrice = (entry: Exclude<Entry<T>, string>, turn: number, firstObservation: boolean) =>
    obsPayloadPrice(entry, turn) + (defaultMeasure ? (firstObservation ? ',"observations":[]'.length : 1) : 0);
  const costs = entries.map((entry, i) => measure(entry, history[i]!));
  if (defaultMeasure && costs.length > 0) {
    // The last retained element carries no trailing comma.
    costs[costs.length - 1]! -= 1;
  }
  const starts = entries.flatMap((text, i) => {
    const entry = history[i]!;
    if (!policy.startsTurn(text, entry, history[i - 1])) return [];
    if (i > 0 && policy.archived?.(entry, i) && policy.archived(history[i - 1]!, i - 1)) return [];
    return [i];
  });
  let first = entries.length;
  // Context-carrying entries already retained, with their `turn` index in
  // the current retained slice. Prepending a candidate turn shifts each by
  // that turn's message count, and the digit growth is priced into the
  // candidate — otherwise the final serialization could overflow and shed
  // every observation.
  const retainedObs: { entry: Exclude<Entry<T>, string>; turn: number }[] = [];
  for (const start of starts.reverse()) {
    const candidateLength = first - start;
    let cost = 0;
    let hasEvidence = retainedObs.length > 0;
    for (let i = start; i < first; i++) {
      cost += costs[i]!;
      const entry = history[i]!;
      if (typeof entry !== 'string') {
        // The observation's reindexed `turn` within this candidate turn.
        cost += obsPrice(entry, i - start, !hasEvidence);
        hasEvidence = true;
      }
    }
    // Reprice the retained observations at their shifted `turn` indexes.
    for (const obs of retainedObs) {
      cost += obsShiftDelta(obs.entry, obs.turn, obs.turn + candidateLength);
    }
    if (cost > budget) {
      // Price the request at its real reindexed size — its observation is
      // always turn 0 and the first message pays no element delimiter.
      // `entries.length` still bounds the tail observations' `turn` digits,
      // whose final positions depend on where the tail stops.
      const requestEntry = history[start]!;
      const requestObservationCost =
        typeof requestEntry === 'string'
          ? 0
          : defaultMeasure
            ? encoder.encode(JSON.stringify({ ...requestEntry.context, turn: 0 })).length + ',"observations":[]'.length
            : obsPrice(requestEntry, 0, true);
      // The request's own delimiter exists in costs[start] only when it is
      // not the last entry; the retained element itself is re-added if any
      // tail entry follows it in the output.
      const requestCost =
        costs[start]! - (defaultMeasure && start < entries.length - 1 ? 1 : 0) + requestObservationCost;
      // The fallback gates on the request message alone — its observation is
      // optional context, kept when it fits and dropped (with every other
      // observation) by bound() when it does not.
      const requestMessageCost = requestCost - requestObservationCost;
      if (first === entries.length && requestMessageCost <= budget) {
        // Retain the request and the newest consecutive tail entries that
        // fit, charging each retained entry's observation as well — the
        // first observation also pays for the `,"observations":[...]` key.
        const keepRequestObservation =
          typeof requestEntry !== 'string' && requestObservationCost <= budget - requestMessageCost;
        let hasObservations = keepRequestObservation;
        budget -= requestMessageCost + (keepRequestObservation ? requestObservationCost : 0);
        let tail = first;
        // Context-carrying tail entries already retained, with their `turn`
        // index in the output. Every retained entry — context or not —
        // prepends a message in front of them and shifts each index by one.
        const tailObs: { entry: Exclude<Entry<T>, string>; turn: number }[] = [];
        while (tail > start + 1 && policy.tailEntry?.(entries[tail - 1]!)) {
          const tailEntry = history[tail - 1]!;
          let price =
            costs[tail - 1]! +
            // The first retained tail entry restores the request delimiter
            // the request price discounted.
            (defaultMeasure && tail === first ? 1 : 0);
          if (typeof tailEntry !== 'string') {
            // A retained observation-bearing entry lands at message index 1.
            price += obsPrice(tailEntry, 1, !hasObservations);
          }
          for (const obs of tailObs) {
            price += obsShiftDelta(obs.entry, obs.turn, obs.turn + 1);
          }
          if (price > budget) {
            break;
          }
          budget -= price;
          for (const obs of tailObs) {
            obs.turn += 1;
          }
          if (typeof tailEntry !== 'string') {
            hasObservations = true;
            tailObs.unshift({ entry: tailEntry, turn: 1 });
          }
          tail -= 1;
        }
        const kept = [start, ...Array.from({ length: first - tail }, (_, position) => tail + position)];
        const observations = kept.flatMap((index, position) => {
          const entry = history[index]!;
          return typeof entry === 'string' || (index === start && !keepRequestObservation)
            ? []
            : [{ ...entry.context, turn: position }];
        });
        return bound(
          observations.length > 0
            ? { messages: [entries[start]!, ...entries.slice(tail)], observations }
            : { messages: [entries[start]!, ...entries.slice(tail)] },
          'newest',
        );
      }
      break;
    }
    first = start;
    budget -= cost;
    for (const obs of retainedObs) {
      obs.turn += candidateLength;
    }
    retainedObs.unshift(
      ...history
        .slice(start, start + candidateLength)
        .flatMap((entry, i) => (typeof entry === 'string' ? [] : [{ entry, turn: i }])),
    );
  }
  const messages = entries.slice(first);
  if (retainedObs.length === 0) {
    return bound({ messages });
  }
  const observations = history
    .slice(first)
    .flatMap((entry, turn) => (typeof entry === 'string' ? [] : [{ ...entry.context, turn }]));
  return bound({ messages, observations });
}

export class DuplicateObservationError extends RangeError {}

// Check the entire envelope before role filtering or projecting any evidence.
export function indexObservations<T extends { turn: number }>(rows: readonly T[] = []) {
  const index = new Map<number, T>();
  for (const row of rows) {
    const { turn } = row;
    if (index.has(turn)) throw new DuplicateObservationError('Duplicate observation turn: ' + turn);
    index.set(turn, row);
  }
  return index;
}

// Restore the entry list the packed envelope encodes: each observation
// reattaches to its turn's message. The inverse of packTurns.
/** Reattach observations to the messages in a packed request. */
export function unpackTurns<T extends object>(packed: PackedTurns<T>): Entry<T>[] {
  const contexts = indexObservations(packed.observations);
  return packed.messages.map((text, index) => {
    const row = contexts.get(index);
    if (!row) return text;
    const { turn, ...context } = row;
    return { text, context: context as Omit<T, 'turn'> };
  });
}

// Encode an entry list into the envelope: each context-carrying entry becomes
// an observation keyed by its turn. No budget — packTurns applies budgets.
/** Encode entries as messages with observations indexed by turn. */
export function packEntries<T extends object>(entries: readonly Entry<T>[]): PackedTurns<T> {
  const observations = entries.flatMap((entry, turn) =>
    typeof entry === 'string' ? [] : [{ ...entry.context, turn }],
  );
  const messages = entries.map(entry => (typeof entry === 'string' ? entry : entry.text));
  return observations.length > 0 ? { messages, observations } : { messages };
}
