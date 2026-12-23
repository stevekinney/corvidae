import { fileURLToPath } from 'node:url';

import { PostgresStorage } from '@lostgradient/storage-postgres';
import { Client, Connection } from '@temporalio/client';
import { DefaultLogger, NativeConnection, Runtime, Worker } from '@temporalio/worker';

import { createApprovalActivities } from './approval-activities';
import { approvalDefinition } from './approval-contract';
import { deploymentOptions } from './deployment';
import { databaseUrl } from './environment-configuration';
import { httpProvider } from './provider';
import { sampleDefinition } from './sample-definition';
import { createStep } from './step';

const argumentsList = process.argv.slice(2);
const { address, namespace, taskQueue } = deploymentOptions(argumentsList);
const [, , , providerUrl, budgetScope = 'corvidae-agent-example'] = argumentsList;
const url = databaseUrl();
if (providerUrl === undefined || url === undefined) {
  throw new Error(
    'The approval Worker needs a provider URL argument and the EXAMPLE_POSTGRES_URL variable.',
  );
}

Runtime.install({ logger: new DefaultLogger('ERROR') });
const storage = new PostgresStorage({ url });
const clientConnection = await Connection.connect({ address });
const connection = await NativeConnection.connect({ address });
try {
  const activities = createApprovalActivities({
    client: new Client({ connection: clientConnection, namespace }),
    storage,
    provider: httpProvider(providerUrl),
    budgetScope: {
      authority: 'corvidae-agent-example',
      budgetScope,
      unit: { kind: 'tokens' },
      limit: '1000',
    },
  });
  const worker = await Worker.create({
    connection,
    namespace,
    taskQueue,
    workflowsPath: fileURLToPath(new URL('../workflow.ts', import.meta.url)),
    activities: {
      step: createStep(approvalDefinition, () =>
        sampleDefinition('example', undefined, { mode: 'on-mutation' }),
      ),
      ...activities,
    },
  });
  await worker.run();
} finally {
  await connection.close();
  await clientConnection.close();
  await storage[Symbol.asyncDispose]();
}
