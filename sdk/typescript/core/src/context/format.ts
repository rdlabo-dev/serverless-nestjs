import { renderDialogue } from './dialogue.js';
import { packWithMemory, type TrimmableKey } from './request.js';
import { openTranscript, dialogueRows } from './transcript.js';
import { transcriptThresholds, type Memory, type Checkpoint, type TranscriptThresholds } from './compaction.js';
import { recallTurns } from './recall.js';
import { indexObservations, packTurns } from './history.js';
import type { Entry, PackedTurns } from './history.js';

type RequestLimits<T extends object> = {
  maxBytes: number;
  trimTail?: TrimmableKey<T>;
};
type Origin = { id: string; time: number; archived?: true };
type DateLabel = (time: number) => string;
/** A message in the application's transcript format. */
export type TranscriptMessage = {
  id: string;
  speaker: 'user' | 'assistant';
  time: number;
  text: string;
  context?: string;
  replyTo?: string;
  checkpoint?: Checkpoint;
};
type Format = { user: string; assistant: string; events?: readonly string[] };

// Wire tags are configured once and shared between the UI and the endpoint.
// Keep source indices stable even when UI-only events interrupt a turn.
/** Interpret dialogue using application-defined message tags. */
export function taggedDialogue(tags: Format) {
  const prefixes = [tags.user, tags.assistant, ...(tags.events ?? [])];
  if (prefixes.some((prefix, i) => !prefix || prefixes.some((other, j) => i !== j && prefix.startsWith(other))))
    throw new TypeError('Expected distinct non-overlapping dialogue prefixes');
  const isEvent = (text: string) => !!tags.events?.some(prefix => text.startsWith(prefix));
  const isReply = (text: string) => text.startsWith(tags.assistant);
  const isUser = (text: string) => !isEvent(text) && !isReply(text);
  function previous(messages: readonly string[]) {
    let seen = false;
    for (let i = messages.length - 1; i >= 0; i--) {
      if (isEvent(messages[i]!)) continue;
      if (seen) return i;
      seen = true;
    }
    return -1;
  }
  function inspect<T extends { turn: number }>({
    messages,
    observations,
  }: {
    messages: readonly string[];
    observations?: readonly T[];
  }) {
    const turns = messages.flatMap((message, turn) => {
      const parsed = parse(message);
      return parsed ? [{ turn, ...parsed }] : [];
    });
    const last = turns.at(-1);
    const latest = last?.role === 'user' ? last.content : '';
    const previousTurn = previous(messages);
    const events = messages.flatMap((event, turn) => (isEvent(event) ? [{ turn, event }] : []));
    const userTexts = Object.freeze(turns.flatMap(({ role, content }) => (role === 'user' ? [content] : [])));
    const replies = new Map<number, Omit<T, 'turn'>>();
    for (const [index, row] of indexObservations(observations)) {
      if (index >= messages.length - 1 || !isReply(messages[index] ?? '')) continue;
      const { turn, ...facts } = row;
      replies.set(index, facts);
    }
    // Skip UI events, never skip a conversational turn with missing evidence.
    const replyAt = (turn?: number | null) => replies.get(turn ?? previousTurn);
    const previousReply = replyAt();
    return {
      turns,
      userTexts,
      latest,
      previousTurn,
      previousReply,
      prior: messages[previousTurn],
      events,
      replies,
      /** Look up facts for a reply by message index, defaulting to the previous dialogue message. */
      replyAt,
    };
  }
  function parse(text: string) {
    if (isEvent(text)) return;
    if (isReply(text)) return { role: 'assistant' as const, content: text.slice(tags.assistant.length) };
    return {
      role: 'user' as const,
      content: text.startsWith(tags.user) ? text.slice(tags.user.length) : text,
    };
  }
  return {
    /** Check for a configured event prefix. */
    isEvent,
    /** Recognize user input, including untagged text. */
    isUser,
    /** Check for the assistant prefix. */
    isReply,
    /** Return the index of the penultimate dialogue message, skipping events, or -1 if absent. */
    previous,
    /** Separate events from dialogue and index reply observations by their original message positions. */
    inspect,
    /** Remove the role prefix and return the message role and content, skipping events. */
    parse,
  };
}

type FactFields<Facts> = Omit<Facts, keyof TranscriptMessage | 'turn' | 'origin'>;

// Even an identity projection must not put private display text, checkpoints
// or routing fields into the model-visible observations.
function factFields<Facts extends object>(
  row: Facts & Partial<TranscriptMessage> & { turn?: unknown; origin?: unknown },
): FactFields<Facts> {
  const { id, time, speaker, text, context, replyTo, checkpoint, turn, origin, ...fields } = row;
  return fields;
}

/** Define how transcript messages become model-visible observations. */
export function transcriptFormat<Facts extends object, Metadata extends object = object>(options: {
  tags: Format;
  maxTextLength: number;
  historyBytes?: number;
  compaction?: TranscriptThresholds;
  locale?: string;
  metadata(date: string): Metadata;
  facts(row: FactFields<Facts>): FactFields<Facts>;
  subjects?(row: FactFields<Facts>): readonly string[];
  /** Explicitly project public reply evidence. Omission keeps observations out of model text. */
  evidence?(row: Partial<FactFields<Facts>>): { data: object; subjects?: readonly string[] } | undefined;
  archiveLabel?(row: FactFields<Facts>): string | undefined;
  searchable?(row: Facts & TranscriptMessage): string;
}) {
  if ('shareEvents' in options) throw new TypeError('Project public events into data instead of shareEvents');
  type Row = Facts & TranscriptMessage;
  type Projection = Partial<FactFields<Facts>>;
  type Observation = Projection & { origin?: Origin & Metadata };
  const format = taggedDialogue(options.tags);
  const compaction = transcriptThresholds(options.compaction);
  const budget = options.historyBytes ?? 16384;
  if (
    !Number.isSafeInteger(budget) ||
    budget < 1 ||
    !Number.isSafeInteger(options.maxTextLength) ||
    options.maxTextLength < 1
  )
    throw new RangeError('Invalid dialogue limits');
  const safeText = (row: Row) => row.context ?? row.text;
  function memory(rows: readonly Row[], date: DateLabel, canCompact = true) {
    return openTranscript(rows, {
      canCompact,
      compaction,
      project: (question, reply) =>
        JSON.stringify({
          date: date(question.time),
          question: safeText(question),
          reply: safeText(reply),
        }),
    });
  }
  function restore<T extends Row>(
    rows: readonly T[],
    question: string,
    date: DateLabel,
    include?: (question: T) => boolean,
  ) {
    const search = options.searchable || options.subjects;
    const { archived, recent } = recallTurns<T, { text: string; context: Projection & { origin: Origin & Metadata } }>(
      dialogueRows(rows),
      search ? question : '',
      {
        activeBudget: search ? Math.floor(budget / 2) : budget,
        locale: options.locale,
        startsTurn: row => row.speaker === 'user',
        include,
        project(row, old) {
          const reply = row.speaker === 'assistant';
          const fields = factFields<Facts>(row);
          const facts: Projection = reply ? options.facts(fields) : {};
          const label = old && reply ? options.archiveLabel?.(fields) : undefined;
          return {
            text: options.tags[row.speaker] + (label ?? safeText(row)),
            context: {
              ...facts,
              origin: {
                ...options.metadata(date(row.time)),
                id: row.id,
                time: row.time,
                ...(old && { archived: true as const }),
              },
            },
          };
        },
        searchable: options.searchable ?? safeText,
        subjects: (row: T) => options.subjects?.(factFields<Facts>(row)) ?? [],
      },
    );
    return [...archived, ...recent];
  }
  function pack(history: readonly Entry<Observation>[], bytes = budget) {
    return packTurns<Observation>(history, bytes, {
      maxTextLength: options.maxTextLength,
      tailEntry: format.isEvent,
      startsTurn: format.isUser,
      archived: entry => typeof entry !== 'string' && !!entry.context.origin?.archived,
    });
  }
  // Rebuild a turn from an authorized, client-owned timeline. A filtered
  // view must never import a checkpoint covering a different selection.
  function openTurn<T extends Row>(
    rows: readonly T[],
    question: string,
    config: {
      date: DateLabel;
      saved?: Pick<TranscriptMessage, 'id' | 'time'>;
      scope?: string;
      previous?: { scope?: string; events: readonly string[] };
      include?: (row: T) => boolean;
      memory?: boolean;
      canCompact?: boolean;
    },
  ) {
    const { date, saved, scope, include } = config;
    const previous = config.previous?.scope === scope && (!include || scope) ? config.previous?.events : undefined;
    const prior = saved ? rows.filter(row => row.id !== saved.id) : rows;
    const history: Entry<Observation>[] = restore(prior, question, date, include);
    if (history.length && previous) history.push(...previous.filter(format.isEvent));
    const text = options.tags.user + question;
    const empty: Projection = {};
    const input = saved
      ? {
          text,
          context: {
            ...empty,
            origin: { ...options.metadata(date(saved.time)), id: saved.id, time: saved.time },
          },
        }
      : text;
    const transcript = config.memory === false || include ? undefined : memory(prior, date, config.canCompact);
    history.push(input);
    const events: string[] = [];
    return {
      scope,
      get events(): readonly string[] {
        return events.slice();
      },
      /** Record a configured event for the next request. */
      event(tag: string, detail: string) {
        if (!options.tags.events?.includes(tag)) throw new TypeError('Unknown dialogue event');
        const entry = tag + detail;
        history.push(entry);
        events.push(entry);
      },
      /** Append an assistant message with optional projected facts and clear pending events. */
      reply(message: string, facts?: Facts) {
        const text = options.tags.assistant + message;
        const context: Observation = facts ? { ...options.facts(factFields<Facts>(facts)), origin: undefined } : {};
        history.push(facts ? { text, context } : text);
        events.length = 0;
      },
      /** Build a bounded request with the current history and available memory. */
      request<Body extends object>(
        body: Body & { memory?: never },
        limits: RequestLimits<Body & PackedTurns<Observation>>,
      ) {
        return request<Body>(body, history, { ...limits, memory: transcript?.memory });
      },
      /** Update the memory queue after checkpoint review when memory is enabled. */
      advance: (accepted?: Checkpoint) => transcript?.advance(accepted),
    };
  }
  function request<T extends object>(
    body: T & { memory?: never },
    history: readonly Entry<Observation>[],
    config: RequestLimits<T & PackedTurns<Observation>> & { memory?: Memory },
  ) {
    const recent = pack(history);
    const packed = packWithMemory<T & PackedTurns<Observation>>(
      { ...body, ...recent },
      { ...config, visible: visibleTurnIds(recent) },
    );
    return packed;
  }
  // Preserve wire indices for follow-up references. Only the host can
  // select which past results may become evidence for this request.
  function dialogue(
    input: PackedTurns<Observation>,
    evidence?: (turn: number) => object | undefined,
  ): { role: 'user' | 'assistant'; content: string }[] {
    return renderDialogue<Observation>(input, (message, entry, turn) => {
      const parsed = format.parse(message);
      if (!parsed) return;
      const { role, content: text } = parsed;
      const origin = entry?.origin;
      const facts = role === 'assistant' ? evidence?.(turn) : undefined;
      if (facts && ['origin', 'reply', 'readTurn'].some(key => Object.hasOwn(facts, key)))
        throw new TypeError('Reserved dialogue evidence field');
      const content = facts ? { origin, reply: text, readTurn: turn, ...facts } : origin ? { origin, text } : text;
      return { role, content };
    });
  }
  function read(input: PackedTurns<Observation>) {
    const question = format.inspect(input);
    const subjects = new Set<string>();
    const history = dialogue(input, turn => {
      const row = question.replies.get(turn);
      if (!row) return;
      const evidence = options.evidence?.(factFields(row) as Projection);
      for (const name of evidence?.subjects ?? []) {
        if (name && (question.latest.includes(name) || question.prior?.includes(name))) subjects.add(name);
      }
      return evidence?.data;
    });
    return {
      ...question,
      history,
      mentionedSubjects: [...subjects],
    };
  }
  return {
    ...format,
    /** Open conversation memory from authorized rows using dated question and reply pairs. */
    memory,
    /** Rebuild history from relevant archived turns and recent exchanges, projecting only selected facts. */
    restore,
    /** Fit history into a byte budget while keeping whole turns and their observations together. */
    pack,
    /** Start a question on an authorized timeline, carrying forward only events from the same scope. */
    openTurn,
    /** Combine the request body, packed history and optional memory within the byte limit. */
    request,
    /** Render model messages with evidence selected by the caller for each reply. */
    dialogue,
    /** Inspect a packed request and return model history and subjects mentioned in the latest exchange. */
    read,
  };
}

/** Collect the source turn IDs represented in request observations. */
export function visibleTurnIds(request: { observations?: readonly { origin?: { id: string } }[] }) {
  return new Set(request.observations?.flatMap(row => (row.origin ? [row.origin.id] : [])));
}
