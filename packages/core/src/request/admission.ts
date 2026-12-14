import { checkHostAccess, snapshotOptions } from '../agent/admission.js';
import type { PreparedTurn } from './transcript.js';
import { agentError } from '../transport/errors.js';
import { checkPlanLimits } from '../usage/invocation.js';
import { checkBudget } from '../usage/limits.js';
import { resolveSelection } from './selection.js';

/** Validate the host's turn before any record loader or tool policy runs. */
export async function admitTurn({ request, dialogue }: PreparedTurn, budget: PreparedTurn['request']['budget']) {
  checkHostAccess(request, 'permissions');
  checkPlanLimits(request);
  const { context, facts, permissions, calendar, selection, locale, ...settings } = snapshotOptions(request, [
    'selection',
    'locale',
    'message',
    'context',
    'calendar',
    'facts',
    'permissions',
    'history',
    'isolated',
    'selected',
    'acknowledgement',
    'budget',
    'constraints',
    'instructions',
    'lookup',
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
  if (turn.acknowledgement === undefined && !turn.constraints?.thanks && locale) {
    const language = locale.split('-')[0]?.toLowerCase();
    if (language === 'ja') turn.acknowledgement = 'どういたしまして。';
    if (language === 'en') turn.acknowledgement = "You're welcome.";
  }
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
    permissions,
    calendar,
    selectedRecord: record?.kind,
    selectionInstructions: selection?.instructions,
  };
}
