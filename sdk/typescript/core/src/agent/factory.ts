import { sharedSettings } from './settings.js';
import { registerRequest, type RequestFactory } from '../request/register.js';
import { checkDelivery } from '../transport/delivery.js';
import {
  checkOrchestration,
  type NoOrchestration,
  checkNoRequest,
  snapshotOptions,
  snapshotPlan,
} from './admission.js';
import { createAgent as conversation } from './create.js';
import { createStructuredAgent, type StructuredAgent, type TextPlan, type ResponsePlan } from './response.js';
import type { StructuredPreset, StructuredProvider } from './structured.js';
import type { TextReply } from '../tools/replies.js';
import type { ToolOperation, ToolServices } from '../tools/registry.js';
import type { StructuredThread } from '../conversation/thread.js';

type Connection =
  | { model: StructuredPreset; models?: Partial<StructuredPreset['models']> }
  | { model: StructuredProvider; models: StructuredPreset['models'] };

const replySettings = [
  ...sharedSettings.filter(key => key !== 'instructions' && key !== 'threads'),
  'onEvent',
  'memory',
  'dialogue',
  'data',
  'maxAnswerLength',
  'unavailable',
  'exhausted',
] as const;
type Named = Record<string, ToolOperation<never>>;
type ReplyOptions<P> = Connection &
  import('./admission.js').HostAuthorized & {
    instructions?: string;
    replies: NoOrchestration & { prepare?: never } & Pick<P, Extract<keyof P, (typeof replySettings)[number]>>;
  };
type WithContext<F, C> = F extends (input: infer I, settings?: infer S) => infer R
  ? (input: I, ...args: object extends C ? [options?: S] : [options: S & { context: C }]) => R
  : never;
type Thread<R, C> = {
  [K in keyof StructuredThread<R>]: K extends 'id' ? string : WithContext<StructuredThread<R>[K], C>;
};
type ReplyAgent<R extends object, C = object> = {
  [K in keyof StructuredAgent<R>]: K extends 'run' | 'handle'
    ? WithContext<StructuredAgent<R>[K], C>
    : StructuredAgent<R>[K] extends (...args: infer Args) => unknown
      ? (...args: Args) => Thread<R, C>
      : never;
};

interface ReplyFactory {
  <T extends Named = Record<never, never>>(
    options: ReplyOptions<TextPlan> & { tools?: T },
  ): ReplyAgent<TextReply, keyof T extends never ? object : ToolServices<T>>;
  (options: ReplyOptions<TextPlan> & { tools: TextPlan['tools'] }): ReplyAgent<TextReply>;
  <R extends object>(options: ReplyOptions<ResponsePlan<R>> & { tools: ResponsePlan<R>['tools'] }): ReplyAgent<R>;
}

function register(input: object) {
  checkOrchestration(input);
  if ('request' in input) return registerRequest(input);
  if ('replies' in input) {
    checkDelivery(input);
    checkNoRequest(input as Parameters<typeof checkNoRequest>[0]);
    const { model, models, tools, instructions, replies, ...rest } = snapshotOptions(
      input as ReplyOptions<TextPlan> & { tools?: TextPlan['tools'] },
      ['model', 'models', 'tools', 'instructions', 'replies'],
    );
    if (Object.keys(rest).length) throw new TypeError('Unsupported reply agent setting: ' + Object.keys(rest)[0]);
    checkOrchestration(replies);
    const plan = snapshotPlan(replies);
    if ('prepare' in replies) throw new TypeError('Unsupported reply setting: prepare');
    for (const key of Object.keys(plan))
      if (!replySettings.some(name => name === key)) throw new TypeError('Unsupported reply setting: ' + key);

    return createStructuredAgent({
      ...plan,
      provider: model,
      models,
      tools,
      instructions,
    } as TextPlan);
  }
  return conversation(input as Parameters<typeof conversation>[0]);
}

export const createAgent = register as RequestFactory & typeof conversation & ReplyFactory;
