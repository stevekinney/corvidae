import { randomUUID } from 'node:crypto';

import { Client, Connection } from '@temporalio/client';

import { deploymentOptions, exampleDefinition, exampleWorkflowName } from './deployment';
import type { runExampleAgent } from './workflow';

const { address, namespace, taskQueue } = deploymentOptions(process.argv.slice(2));
const sessionId = randomUUID();

const connection = await Connection.connect({ address });
try {
  const { workflow } = new Client({ connection, namespace });
  const started = await workflow.start<typeof runExampleAgent>(exampleWorkflowName, {
    workflowId: `agent-example/${sessionId}`,
    taskQueue,
    args: [{ sessionId, definition: exampleDefinition, prompt: 'Remember the example value.' }],
  });
  const exactRun = workflow.getHandle<typeof runExampleAgent>(
    started.workflowId,
    started.firstExecutionRunId,
    { followRuns: false },
  );
  const result = await exactRun.result();
  process.stdout.write(`${JSON.stringify(result)}\n`);
} finally {
  await connection.close();
}
