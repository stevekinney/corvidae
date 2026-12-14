import { proxyActivities, workflowInfo } from '@temporalio/workflow';

import type { ExampleStep } from './deployment';

interface ExampleRun {
  readonly sessionId: string;
  readonly definition: string;
  readonly prompt: string;
}

const { step } = proxyActivities<{ step: ExampleStep }>({
  startToCloseTimeout: '5 minutes',
  retry: { maximumAttempts: 1 },
});

export async function runExampleAgent({ sessionId, definition, prompt }: ExampleRun) {
  const first = await step({ definition, input: { prompt } });
  const second = await step({ definition, input: { snapshot: first.snapshot } });
  const { workflowId, runId } = workflowInfo();
  return { sessionId, workflowId, runId, definition, text: second.text };
}
