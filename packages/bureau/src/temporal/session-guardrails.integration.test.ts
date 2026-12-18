import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

const guardrails = await scenarioOutcome(
  'session-guardrails-scenario.test-support.ts',
  'Bureau Temporal guardrails verified.',
);

test('applies the pinned revision, Worker policy and session taint to Temporal tool calls', () => {
  rethrow(guardrails);
});
