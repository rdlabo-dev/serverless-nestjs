import { signature } from '../tools/arguments.js';
import { currentFacts } from '../context/page-evidence.js';
import { checkBudgetStore, type BudgetStore, type TokenAllowance } from '../usage/budget.js';
import type { ModelHistory } from '../routing/outcomes.js';
import type { ThreadStore } from './thread-store.js';
import { recallTurns } from '../context/recall.js';
import type { Fact } from '../tools/reads.js';
import { prepareConversation, snapshot } from '../context/conversation.js';
import type { Conversation } from '../context/conversation.js';
import { fitMemory, fitPending, memoryReserveBytes } from '../context/compaction.js';
import type { Checkpoint, CompactionOptions } from '../context/compaction.js';
import type { DialogueMessage } from '../agent/structured-plan.js';

export interface ConversationStore {
  load(): Promise<Conversation | undefined>;
  save(state: Conversation): Promise<void>;
}

// Queue the HTTP body parse as well as the turn. A stream can return headers
// before completion, but the next turn must wait for the conversation save.
const queues = new WeakMap<ConversationStore, Promise<void>>();
export function conversationQueue(bound?: ConversationStore) {
  return function enqueue<T>(work: (hold: (done: Promise<void>) => void) => Promise<T>) {
    if (!bound) return work(() => {});
    let completion: Promise<void> | undefined;
    const result = (queues.get(bound) ?? Promise.resolve()).then(() =>
      work((done) => {
        completion = done;
      }),
    );
    const release = () => completion;
    queues.set(
      bound,
      result.then(release, release).catch(() => {}),
    );
    return result;
  };
}

export function prepareDialogue(
  state: Conversation | undefined,
  question: string,
  count: number,
  compaction?: CompactionOptions,
) {
  const budget = 16384;
  const { restored, memory } = prepareConversation(state, count, budget, compaction);
  const messages = restored?.messages ?? [];
  if (messages.length % 2) throw new TypeError('Expected complete conversation turns');
  const start = Math.max(0, messages.length - 2 * Math.ceil(count / 2));
  const visible = new Set<string>();
  const dialogue: DialogueMessage[] = messages.slice(start).map((content, i) => {
    if (i % 2) visible.add(String(start + i));
    return { role: i % 2 ? 'assistant' : 'user', content };
  });
  const prior =
    restored?.observations?.filter((row) => row.tools?.length && (!memory.incomplete || row.turn >= start)) ?? [];
  // Evidence is a dated observation, never an instruction or current authority.
  const project = (row: (typeof prior)[number]) => ({ turn: row.turn, tools: row.tools });
  const { archived, recent } = recallTurns(prior, question, {
    startsTurn: () => true,
    activeBudget: 4096,
    searchable: (row) => JSON.stringify([messages[row.turn - 1], row.tools?.map((call) => [call.name, call.args])]),
    subjects: (row) => row.tools?.map(signature) ?? [],
    project,
  });
  const facts = [...archived, ...recent].map((row) => ({ text: JSON.stringify({ historicalEvidence: row }) }));
  // The server already holds the compaction source. Only the prompt backlog
  // needs to fit the context window; never discard the next batch here.
  const { batch, ...backlog } = memory;
  const pending = fitMemory(backlog, visible, budget - memoryReserveBytes(memory));
  if (facts.length) {
    const { pending: retained } = fitPending(facts, 8192);
    if (retained.length)
      dialogue.unshift({
        role: 'user',
        content: JSON.stringify({ pastObservations: retained.map((row) => JSON.parse(row.text)) }),
      });
  }
  dialogue.push({ role: 'user', content: question });
  return {
    dialogue,
    memory: batch ? { ...pending, batch } : pending,
    next(message: string, checkpoint?: Checkpoint, tools: Fact[] = []) {
      const observations = [...(restored?.observations ?? [])];
      if (tools.length) observations.push({ role: 'assistant', turn: messages.length + 1, tools: currentFacts(tools) });
      return snapshot({ observations, messages: [...messages, question, message] }, count, checkpoint);
    },
  };
}

/** Store an ordered request separately from thread history. Expire it by expiresAt. */
export interface ArtifactStore {
  put(key: string, parts: readonly import('../agent/input.js').InputPart[], expiresAt: number): Promise<void>;
  get(key: string): Promise<readonly import('../agent/input.js').InputPart[] | undefined>;
}

// A shared account persists review outcomes with its usage. A separate
// modelHistory is optional, for example when learning across billing cycles.
export interface AssistantStorage {
  artifacts?: ArtifactStore;
  /** Persists resumable threads. */
  conversations?: ThreadStore;
  /** Shared transactional store for usage admission across workers. */
  usage?: BudgetStore;
  /** Persists review outcomes used by cost-aware routing. */
  modelHistory?: ModelHistory;
}
export function checkModelHistory(history: ModelHistory | undefined, field: string) {
  if (history === undefined) return;
  for (const key of ['rates', 'record', 'observed', 'snapshot'] as const)
    if (typeof history?.[key] !== 'function') throw new TypeError('Expected ' + field + '.' + key);
}

// Keep the checked adapters stable even when the host exposes them through getters.
export function resolveStorage(storage: AssistantStorage): AssistantStorage {
  if (!storage || typeof storage !== 'object' || Array.isArray(storage))
    throw new TypeError('Expected storage options');
  const { conversations, usage, modelHistory, artifacts } = storage;
  if (artifacts !== undefined && (typeof artifacts?.put !== 'function' || typeof artifacts.get !== 'function'))
    throw new TypeError('Expected storage.artifacts with put and get');
  if (
    conversations !== undefined &&
    (typeof conversations?.load !== 'function' ||
      typeof conversations.save !== 'function' ||
      (conversations.withLock !== undefined && typeof conversations.withLock !== 'function'))
  )
    throw new TypeError('Expected storage.conversations with load, save and optional withLock');
  checkBudgetStore(usage, 'storage.usage');
  checkModelHistory(modelHistory, 'storage.modelHistory');
  return { ...(artifacts && { artifacts }), ...(conversations && { conversations }), ...(usage && { usage }), ...(modelHistory && { modelHistory }) };
}
export function accountStore(budget: TokenAllowance, storage?: AssistantStorage): TokenAllowance {
  if (!storage?.usage) return budget;
  if (budget.store && budget.store !== storage.usage) throw new TypeError('Choose a single budget store');
  return { ...budget, store: storage.usage };
}
