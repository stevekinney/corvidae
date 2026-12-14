import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';

import { operationActivity } from './failure-activities';

const [address, namespace, taskQueue, journal] = process.argv.slice(2);
if (
  address === undefined ||
  namespace === undefined ||
  taskQueue === undefined ||
  journal === undefined
) {
  throw new Error(
    'The crashing Activity Worker requires its Temporal connection and provider journal.',
  );
}

// The parent owns the server and journal. Stop if its outer hang guard kills it.
process.once('disconnect', () => process.kill(process.pid, 'SIGTERM'));
if (!process.connected) throw new Error('The Activity Worker requires its parent IPC channel.');
Runtime.install({ logger: new DefaultLogger('ERROR') });
const connection = await NativeConnection.connect({ address });
try {
  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue,
    activities: { performOperation: operationActivity(journal, true) },
  });
  await worker.run();
} finally {
  await connection.close();
}
