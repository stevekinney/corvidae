import { activityInfo } from '@temporalio/activity';

import { sampleDefinition } from './example/sample-definition';
import { runOperativeStep, type StepResult, type StepSnapshot } from './example/whole-step';

export type { StepResult } from './example/whole-step';

export const LOST_STEP_RESULT = 'Fixture lost the Activity result after the tool executed.';

export interface StepRequest {
  readonly snapshot?: StepSnapshot;
  readonly failAfterFirstToolCall?: boolean;
  readonly value?: string;
}

/** Runs a real step on the Activity host and can lose its result after the tool has run. */
export async function agentStep(
  request: StepRequest,
  recordEffect: (info: ReturnType<typeof activityInfo>) => void,
): Promise<StepResult> {
  const info = activityInfo();
  const input =
    request.snapshot === undefined
      ? 'Store the fixture value.'
      : { conversation: request.snapshot.conversation };
  const result = await runOperativeStep(
    sampleDefinition(request.value ?? 'fixture', () => recordEffect(info)),
    input,
  );
  if (request.failAfterFirstToolCall && info.attempt === 1) {
    throw new Error(LOST_STEP_RESULT);
  }
  return result;
}
