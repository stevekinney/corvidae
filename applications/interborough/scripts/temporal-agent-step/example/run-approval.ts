import { randomUUID } from 'node:crypto';

import { Client, Connection } from '@temporalio/client';

import { approvalDefinition, approvalWorkflowName } from './approval-contract';
import { deploymentOptions } from './deployment';
import type { runApprovedAgent } from './workflow';

const { address, namespace, taskQueue } = deploymentOptions(process.argv.slice(2));
const sessionId = randomUUID();

const connection = await Connection.connect({ address });
try {
  const { workflow } = new Client({ connection, namespace });
  const started = await workflow.start<typeof runApprovedAgent>(approvalWorkflowName, {
    workflowId: `agent-approval-example/${sessionId}`,
    taskQueue,
    args: [{ sessionId, definition: approvalDefinition, prompt: 'Remember the example value.' }],
  });
  const { workflowId, firstExecutionRunId: runId } = started;
  // A reviewer needs these two identifiers before the Run can finish.
  process.stdout.write(`${JSON.stringify({ workflowId, runId })}\n`);
  const exactRun = workflow.getHandle<typeof runApprovedAgent>(workflowId, runId, {
    followRuns: false,
  });
  process.stdout.write(`${JSON.stringify(await exactRun.result())}\n`);
} finally {
  await connection.close();
}
