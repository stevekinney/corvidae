import { patched } from '@temporalio/workflow';

import type { ContinuationInput, ContinuationResult } from './continuation-contract';
import { runPinnedAgent } from './continuation-workflow';

/** The new default applies to new sessions, with the original branch available during replay. */
export function runContinuableAgent(input: ContinuationInput): Promise<ContinuationResult> {
  const workerDefault = patched('fixture-definition-v2') ? 'fixture-v2' : 'fixture-v1';
  return runPinnedAgent(input, workerDefault);
}
