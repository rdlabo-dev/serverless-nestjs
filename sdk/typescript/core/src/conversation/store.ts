import { currentFacts } from '../context/page-evidence.js';
import { checkBudgetStore, type BudgetStore } from '../usage/budget-store.js';
import type { TokenAllowance } from '../usage/budget.js';
import type { ModelHistory } from '../routing/outcomes.js';
import type { ThreadStore } from './thread-store.js';
import type { Fact } from '../tools/reads.js';
import { prepareConversation, snapshot, pastEvidence } from '../context/conversation.js';
import type { Conversation } from '../context/conversation.js';
import { fitMemory, memoryReserveBytes } from '../context/compaction.js';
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
      work(done => {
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
  const { restored, memory, recentStart: start } = prepareConversation(state, count, budget, compaction);
  const messages = restored?.messages ?? [];
  if (messages.length % 2) throw new TypeError('Expected complete conversation turns');
  const visible = new Set<string>();
  const dialogue: DialogueMessage[] = messages.slice(start).map((content, i) => {
    if (i % 2) visible.add(String(start + i));
    return { role: i % 2 ? 'assistant' : 'user', content };
  });
  const evidence = pastEvidence((restored?.observations ?? []).filter(row => !memory.incomplete || row.turn >= start));
  if (evidence) dialogue.unshift(evidence);
  // The server already holds the compaction source. Only the prompt backlog
  // needs to fit the context window; never discard the next batch here.
  const { batch, ...backlog } = memory;
  const pending = fitMemory(backlog, visible, budget - memoryReserveBytes(memory));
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
// modelHistory is optional, for example when reporting across billing cycles.
export interface AssistantStorage {
  artifacts?: ArtifactStore;
  /** Persists resumable threads. */
  conversations?: ThreadStore;
  /** Shared transactional store for usage admission across workers. */
  usage?: BudgetStore;
  /** Records model usage and reviewer decisions. */
  modelHistory?: ModelHistory;
}
export function checkModelHistory(history: ModelHistory | undefined, field: string) {
  if (history === undefined) return;
  for (const key of ['record', 'snapshot'] as const)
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
  return {
    ...(artifacts && { artifacts }),
    ...(conversations && { conversations }),
    ...(usage && { usage }),
    ...(modelHistory && { modelHistory }),
  };
}
export function accountStore(budget: TokenAllowance, storage?: AssistantStorage): TokenAllowance {
  if (!storage?.usage) return budget;
  if (budget.store && budget.store !== storage.usage) throw new TypeError('Choose a single budget store');
  return { ...budget, store: storage.usage };
}
