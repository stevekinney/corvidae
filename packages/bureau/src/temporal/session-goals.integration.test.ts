import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

const goals = await scenarioOutcome(
  'session-goal-scenario.test-support.ts',
  'Bureau Temporal goals verified.',
);

test('runs a goal across attempts on Temporal until its validator accepts or its limit ends it', () => {
  rethrow(goals);
});
