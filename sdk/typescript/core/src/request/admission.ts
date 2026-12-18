import { checkOrchestration, checkHostAccess, retiredSettings } from '../agent/admission.js';
import type { PreparedTurn } from './transcript.js';
import { agentError } from '../transport/errors.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkBudget } from '../usage/limits.js';

export function admitTurn({ request, dialogue }: PreparedTurn, budget: PreparedTurn['request']['budget']) {
  for (const key of retiredSettings) if (key in request) throw new TypeError('Unsupported request setting: ' + key);
  checkOrchestration(request);
  checkHostAccess(request);
  checkPlanLimits(request);
  const {
    context,
    calendar,
    message: supplied,
    history,
    budget: allowance,
    instructions,
    data,
    maxLength,
    maxFields,
    maxValueLength,
  } = request;
  const message = dialogue?.message ?? supplied;
  if (typeof message !== 'string' || !message.trim()) return agentError('invalid_request');
  const turn = {
    message,
    history: dialogue?.history ?? history,
    budget: allowance,
    instructions,
    data,
    maxLength,
    maxFields,
    maxValueLength,
  };
  checkBudget(turn.budget);
  if (budget !== undefined && turn.budget !== undefined) throw new TypeError('Supply one budget per turn');
  if (context !== null && (!context || typeof context !== 'object'))
    throw new TypeError('Expected an authorized tool context or null');
  turn.budget ??= budget;
  return { turn, context, calendar };
}
