import { fileURLToPath } from 'node:url';

import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';

import { deploymentOptions, exampleDefinition } from './deployment';
import { sampleDefinition } from './sample-definition';
import { createStep } from './step';

const { address, namespace, taskQueue } = deploymentOptions(process.argv.slice(2));

const step = createStep(exampleDefinition, () => sampleDefinition('example'));

Runtime.install({ logger: new DefaultLogger('ERROR') });
const connection = await NativeConnection.connect({ address });
try {
  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue,
    workflowsPath: fileURLToPath(new URL('../workflow.ts', import.meta.url)),
    activities: { step },
  });
  await worker.run();
} finally {
  await connection.close();
}
