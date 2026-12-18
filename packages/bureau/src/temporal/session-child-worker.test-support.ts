/**
 * A Workflow Worker for the child-agent scenario in a process of its own, which the test starts
 * and kills by SIGKILL when the scenario asks (COR-3187). It runs Workflows only, from the bundle
 * the scenario built: the scenario runs every Activity, so a kill loses only Workflow Tasks. Its
 * sticky queue lapses at once, so a replacement takes the next Workflow Task without waiting.
 */
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';

const [address, namespace, taskQueue, codePath] = process.argv.slice(2);
if (
  address === undefined ||
  namespace === undefined ||
  taskQueue === undefined ||
  codePath === undefined
) {
  throw new Error('The child Worker requires its Temporal connection and Workflow bundle.');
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
    workflowBundle: { codePath },
    stickyQueueScheduleToStartTimeout: '1 second',
  });
  await worker.run();
} finally {
  await connection.close();
}
