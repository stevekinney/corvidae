/**
 * A step Activity Worker that dies by SIGKILL once each of the scenario's four crash points is
 * reached: after a repeat-safe tool's saved result, after an effect that is not repeat-safe, in
 * the middle of a repeat-safe tool, and after an effect it ran with no saved-result store. The
 * scenario owns the Temporal server, the store and the journal; the test starts this Worker when
 * the scenario asks for it.
 */
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';

import {
  retryActivities,
  savedResultStore,
  STORELESS_CRASH_AGENT,
} from './step-retry-fixtures.test-support';

const [address, namespace, taskQueue, journalPath, storePath] = process.argv.slice(2);
if (
  address === undefined ||
  namespace === undefined ||
  taskQueue === undefined ||
  journalPath === undefined ||
  storePath === undefined
) {
  throw new Error('The crashing Worker requires its Temporal connection, journal and store.');
}

// The test holds this Worker's input open while it runs. Stop if the test goes away.
process.stdin.once('end', () => process.kill(process.pid, 'SIGTERM')).resume();
Runtime.install({ logger: new DefaultLogger('ERROR') });

const crashPoints = 4;
let reached = 0;
/** Holds each step at its crash point until all have arrived, then ends the process at once. */
const park = () => {
  reached += 1;
  if (reached === crashPoints) process.kill(process.pid, 'SIGKILL');
  return new Promise<void>(() => {});
};

const connection = await NativeConnection.connect({ address });
try {
  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue,
    activities: retryActivities({
      journalPath,
      store: savedResultStore(storePath),
      park,
      // As a Worker of a rollout that has not given it the store yet.
      withoutStoreFor: (agentName) => agentName === STORELESS_CRASH_AGENT,
    }),
  });
  await worker.run();
} finally {
  await connection.close();
}
