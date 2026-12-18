// The same portable action wrapper as Core owns parsing, preview refresh and
// the final permission check. Only Rust can advance from consent to dispatch.
import { dispatchCall, signature } from '../../sdk/typescript/core/dist/tools/arguments.js';
import { toolOutcomes } from '../../sdk/typescript/core/dist/tools/outcomes.js';
import { reconcilers } from '../../sdk/typescript/core/dist/tools/confirmation.js';
import { completedAction, operationReceipt } from '../../sdk/typescript/core/dist/tools/receipt.js';
import { consumeApproval, actionStart } from '../../sdk/typescript/core/dist/tools/terminal.js';

export async function workerAction(request, tools, pending, journal, signal, step) {
  const source = request.preview ?? request.reconcile;
  const tool = tools[source.name];
  const conflict = () => step(null, { failure: 'thread_conflict' });
  const denied = () => step(null, { failure: 'forbidden' });
  const authorize = async () => {
    signal.throwIfAborted();
    const allowed = await journal.authorize(source.name);
    signal.throwIfAborted();
    return allowed === true;
  };
  if (!(await authorize())) return denied();
  if (request.reconcile) {
    const reconcile = reconcilers.get(tool);
    if (!reconcile) return conflict();
    const status = await reconcile({ idempotencyKey: journal.operation, abortSignal: signal });
    signal.throwIfAborted();
    return step({ status, text: completedAction });
  }
  // Restored calls have no JS parser cache. Never approve a different value
  // if a schema transform or default has changed since the pause.
  const call = pending ? pending.lookup(source)?.call : dispatchCall(structuredClone(source), 'agent');
  if (!call || (!pending && !(await tool.validate(call))) || signature(call) !== signature(source)) return conflict();
  const revoked = Error('forbidden');
  toolOutcomes.set(call, {
    end() {},
    requireApproval: true,
    async reauthorize() {
      if (!(await authorize())) throw revoked;
    },
  });
  let next,
    started = false;
  let result;
  try {
    result = await tool.execute(call, {
      abortSignal: signal,
      [actionStart]() {
        started = true;
      },
      async [consumeApproval](name, args, preview) {
        if (signature({ name, args }) !== signature(source)) return;
        next = step(preview);
        if (!next.approve) return;
        const approval = await journal.approve(structuredClone(next.pending));
        signal.throwIfAborted();
        next = step(approval ?? false);
        if (!next.claim) return;
        if (!(await authorize())) throw revoked;
        const receipt = await journal.claim(structuredClone(next.claim));
        signal.throwIfAborted();
        next = step(receipt ?? false);
        if (next.execute) return journal.operation;
      },
    });
  } catch (error) {
    if (error === revoked) return denied();
    throw error;
  }
  if (!next) return conflict();
  if (!next.execute) return next;
  if (!started) return conflict();
  return step(result?.status === 'completed' ? [operationReceipt(result)] : { status: 'version_conflict' });
}
