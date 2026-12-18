/**
 * An Activity Worker for the tool-approval scenario in a process of its own, which the test starts
 * and kills by SIGKILL when the scenario asks (COR-3182). With `park`, it holds each settlement of
 * an approved call before the call runs. The scenario owns the Temporal server, the stores and the
 * journal. The expiry scenario (COR-3183) also gives it the Workflow code, so it runs the Runs
 * too, and the lifetime of each approval's binding.
 */
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';

import {
  approvalActivities,
  approvalStore,
  savedResultFile,
} from './session-approval-fixtures.test-support';

const [
  address,
  namespace,
  taskQueue,
  journalPath,
  approvalPath,
  savedPath,
  mode,
  workflowsPath,
  bindingTtl,
] = process.argv.slice(2);
if (
  address === undefined ||
  namespace === undefined ||
  taskQueue === undefined ||
  journalPath === undefined ||
  approvalPath === undefined ||
  savedPath === undefined
) {
  throw new Error('The approval Worker requires its Temporal connection, stores and journal.');
}

// The test holds this Worker's input open while it runs. Stop if the test goes away.
process.stdin.once('end', () => process.kill(process.pid, 'SIGTERM')).resume();
Runtime.install({ logger: new DefaultLogger('ERROR') });

const connection = await NativeConnection.connect({ address });
try {
  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue,
    ...(workflowsPath === undefined || workflowsPath === '' ? {} : { workflowsPath }),
    activities: approvalActivities({
      journalPath,
      approvals: approvalStore(approvalPath, journalPath),
      savedResults: savedResultFile(savedPath),
      parkSettlement: mode === 'park',
      ...(bindingTtl === undefined || bindingTtl === ''
        ? {}
        : { approvalBindingTtlMs: Number(bindingTtl) }),
    }),
  });
  await worker.run();
} finally {
  await connection.close();
}
