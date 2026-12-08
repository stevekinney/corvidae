import {
  CancellationScope,
  condition,
  defineQuery,
  makeContinueAsNewFunc,
  proxyActivities,
  setHandler,
  workflowInfo,
} from '@temporalio/workflow';

import type { StepRequest, StepResult } from './activity';
import {
  parkedCheckpointName,
  type Checkpoint,
  type ContinuationInput,
  type ContinuationResult,
  type DefinitionRevision,
} from './continuation-contract';

const parkedCheckpoint = defineQuery<ContinuationResult | undefined>(parkedCheckpointName);
const { pinnedStep, holdCheckpoint, releaseCheckpoint } = proxyActivities<{
  pinnedStep(definition: DefinitionRevision, request: StepRequest): Promise<StepResult>;
  holdCheckpoint(runId: string): Promise<void>;
  releaseCheckpoint(runId: string): Promise<void>;
}>({ startToCloseTimeout: '5 minutes', retry: { maximumAttempts: 1 } });

export function runContinuableAgent(input: ContinuationInput): Promise<ContinuationResult> {
  return runPinnedAgent(input, 'fixture-v1');
}

export async function runPinnedAgent(
  input: ContinuationInput,
  workerDefault: DefinitionRevision,
): Promise<ContinuationResult> {
  let checkpoint: Checkpoint;
  if (input.kind === 'start') {
    const committed = await pinnedStep(workerDefault, {});
    const { runId, historyLength, continueAsNewSuggested } = workflowInfo();
    checkpoint = {
      kind: 'checkpoint',
      sessionId: input.sessionId,
      parkAfterResume: input.parkAfterResume,
      definition: workerDefault,
      snapshot: committed.snapshot,
      checkpointRunId: runId,
      checkpointHistoryLength: historyLength,
    };

    if (continueAsNewSuggested || historyLength >= input.historyEventLimit) {
      const continueOnSuccessor = makeContinueAsNewFunc<typeof runContinuableAgent>({
        taskQueue: input.successorTaskQueue,
      });
      return continueOnSuccessor(checkpoint);
    }
  } else {
    checkpoint = input;
  }

  let parked: ContinuationResult | undefined;
  setHandler(parkedCheckpoint, () => parked);
  const { workflowId, runId } = workflowInfo();
  const resumed = await pinnedStep(checkpoint.definition, { snapshot: checkpoint.snapshot });
  const result: ContinuationResult = {
    execution: { sessionId: checkpoint.sessionId, workflowId, runId },
    definition: checkpoint.definition,
    workerDefault,
    checkpointRunId: checkpoint.checkpointRunId,
    checkpointHistoryLength: checkpoint.checkpointHistoryLength,
    text: resumed.text,
  };
  if (checkpoint.parkAfterResume) {
    try {
      await holdCheckpoint(runId);
      parked = result;
      await condition(() => false);
    } finally {
      await CancellationScope.nonCancellable(() => releaseCheckpoint(runId));
    }
  }
  return result;
}
