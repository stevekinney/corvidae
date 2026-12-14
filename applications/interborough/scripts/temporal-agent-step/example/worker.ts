import { fileURLToPath } from 'node:url';

import { ApplicationFailure } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';

import { deploymentOptions, exampleDefinition, type ExampleStep } from './deployment';
import { sampleDefinition } from './sample-definition';
import { runOperativeStep } from './whole-step';

const { address, namespace, taskQueue } = deploymentOptions(process.argv.slice(2));

const step: ExampleStep = async ({ definition, input }) => {
  if (definition !== exampleDefinition) {
    throw ApplicationFailure.nonRetryable(
      'The pinned agent definition is unavailable.',
      'UnknownDefinition',
    );
  }
  if ('prompt' in input) return runOperativeStep(sampleDefinition('example'), input.prompt);
  if (input.snapshot.version !== 1) {
    throw ApplicationFailure.nonRetryable(
      'The agent checkpoint version is unsupported.',
      'UnknownCheckpointVersion',
    );
  }
  return runOperativeStep(sampleDefinition('example'), {
    conversation: input.snapshot.conversation,
  });
};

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
