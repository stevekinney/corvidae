/**
 * What one caller reads of the paired Worker a run uses (COR-3671). A run's record holds the Worker's
 * identifier and a fixed code. Whoever paired the Worker reads its name, added at the read from the
 * enrollment. Everybody else who may read the run reads the same facts with no name, no identifier
 * and no connection, and so does an API key, whoever it belongs to.
 *
 * @module worker-run-view
 */

import type { Principal } from '@lostgradient/backchannel';
import {
  approvalChangesOf,
  ownerOfPrincipal,
  type RunWorker,
  type RunWorkerDescription,
} from '@lostgradient/bureau';

import {
  failureText,
  isWorkerFailureCode,
  ownersFailureText,
  waitText,
  type WorkerWait,
} from './worker-words.ts';

type RunWorkerViewOptions = {
  /** Who paired an installation, and what they call it. */
  readonly pairedBy: (
    installationId: string,
  ) => Promise<{ readonly owner: string; readonly label: string } | undefined>;
  /** What the run waits for its Worker for now, if it does. */
  readonly waitOf: (runId: string) => Promise<WorkerWait | undefined>;
};

/** For `BureauHandlerOptions.describeRunWorker`. */
export function createRunWorkerView({ pairedBy, waitOf }: RunWorkerViewOptions) {
  /** The Worker's name, for whoever paired it alone. Who that is can't be known without its row. */
  async function labelFor(principal: Principal, worker: RunWorker): Promise<string | undefined> {
    const owner = ownerOfPrincipal(principal);
    if (owner === undefined || approvalChangesOf(principal) === 'stricter') return undefined;
    const pairing = await pairedBy(worker.installationId).catch(() => undefined);
    return pairing?.owner === owner ? pairing.label : undefined;
  }

  return async (
    principal: Principal,
    runId: string,
    worker: RunWorker | undefined,
  ): Promise<RunWorkerDescription> => {
    const [label, wait] = await Promise.all([
      worker === undefined ? undefined : labelFor(principal, worker),
      // What can't be read now is said at the next read.
      waitOf(runId).catch(() => undefined),
    ]);
    const waiting = wait && { reason: wait.reason, message: waitText(wait, label) };
    if (worker === undefined || label === undefined) return { waiting };
    const { installationId, connection, billing, reason } = worker;
    const shown = reason === undefined ? undefined : ownersFailureText(reason, label);
    return {
      worker: { installationId, label, connection, billing },
      waiting,
      ...(shown === undefined || !isWorkerFailureCode(reason!)
        ? {}
        : { failure: { stored: failureText(reason), shown } }),
    };
  };
}
