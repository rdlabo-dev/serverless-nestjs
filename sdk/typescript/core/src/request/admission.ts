import { checkHostAccess, snapshotOptions } from '../agent/admission.js';
import type { PreparedTurn } from './transcript.js';
import { agentError } from '../transport/errors.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkBudget } from '../usage/limits.js';
import { resolveSelection } from './selection.js';

/** Validate the host's turn before any record loader or tool policy runs. */
export async function admitTurn({ request, dialogue }: PreparedTurn, budget: PreparedTurn['request']['budget']) {
  if ('lookup' in request) throw new TypeError('Unsupported request setting: lookup');
  checkHostAccess(request);
  checkPlanLimits(request);
  const { context, facts, calendar, selection, ...settings } = snapshotOptions(request, [
    'selection',
    'message',
    'context',
    'calendar',
    'facts',

    'history',
    'isolated',
    'selected',
    'acknowledgement',
    'budget',
    'constraints',
    'instructions',

    'data',
    'sharedData',
    'maxLength',
    'maxFields',
    'maxValueLength',
    'descriptions',
    'readInstructions',
  ]);
  const message = dialogue?.message ?? settings.message;
  if (typeof message !== 'string' || !message.trim()) return agentError('invalid_request');
  const turn = { ...settings, message, history: dialogue?.history ?? settings.history };
  if (dialogue?.screenEvents?.length) turn.sharedData = { screenEvents: dialogue.screenEvents, ...turn.sharedData };
  checkBudget(turn.budget);
  if (budget !== undefined && turn.budget !== undefined) throw new TypeError('Supply one budget per turn');
  if (context !== null && (!context || typeof context !== 'object'))
    throw new TypeError('Expected an authorized tool context or null');
  const record = await resolveSelection(selection, context);
  if (record instanceof Response) return record;
  if (record) turn.selected = true;
  if (record?.data) turn.data = { ...turn.data, ...record.data };
  turn.isolated ??= context === null || !!record?.data;
  turn.budget ??= budget;
  return {
    turn,
    context,
    facts,

    calendar,
    selectedRecord: record?.kind,
    selectionInstructions: selection?.instructions,
  };
}
