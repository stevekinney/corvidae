import { Client, Connection } from '@temporalio/client';
import { approvalOperations } from 'sempiternal-web';
import { createTemporalOperator } from 'sempiternal-web/server';

const connectionId = 'example';

const [address, namespace, workflowId, runId, principal, command] = process.argv.slice(2);
if (
  address === undefined ||
  namespace === undefined ||
  workflowId === undefined ||
  runId === undefined ||
  principal === undefined
) {
  throw new Error(
    'Usage: decide.js <address> <namespace> <workflow ID> <run ID> <principal> [decision JSON]',
  );
}

const connection = await Connection.connect({ address });
try {
  const { executor } = createTemporalOperator(new Client({ connection, namespace }), {
    identity: 'corvidae-agent-example',
  });
  const scope = { connectionId, authorizationKey: 'example' };
  const execution = {
    kind: 'workflow-execution',
    connectionId,
    namespace,
    workflowId,
    runId,
  };
  // With no decision this reads the open request. The reviewer is whoever runs this command: a host
  // that serves other people authenticates them and authorizes the execution itself.
  const operation = command === undefined ? approvalOperations.inspect : approvalOperations.decide;
  const result = await executor.execute(
    operation.descriptor.id,
    command === undefined ? { execution } : { ...JSON.parse(command), execution },
    scope,
    { principal, scope, authorize: () => 'allowed' },
  );
  process.stdout.write(`${JSON.stringify(result)}\n`);
  if (!result.ok) process.exitCode = 1;
} finally {
  await connection.close();
}
