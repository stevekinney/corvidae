import { ActivityFailure, ApplicationFailure, proxyActivities } from '@temporalio/workflow';

import {
  unknownProviderOutcome,
  type OperationOutcome,
  type OperationRequest,
  type ProviderReceipt,
} from './failure-contract';

export async function runRecoverableOperation(
  request: OperationRequest,
  activityTaskQueue: string,
): Promise<OperationOutcome> {
  const { performOperation } = proxyActivities<{
    performOperation(request: OperationRequest): Promise<ProviderReceipt>;
  }>({
    taskQueue: activityTaskQueue,
    startToCloseTimeout: '5 minutes',
    heartbeatTimeout: '3 seconds',
    retry: { maximumAttempts: 2, initialInterval: '1 millisecond' },
  });
  try {
    const receipt = await performOperation(request);
    return { status: 'recorded', receipt };
  } catch (error) {
    if (
      error instanceof ActivityFailure &&
      error.cause instanceof ApplicationFailure &&
      error.cause.type === unknownProviderOutcome
    ) {
      return { status: 'needs-reconciliation', operationId: request.id };
    }
    throw error;
  }
}
