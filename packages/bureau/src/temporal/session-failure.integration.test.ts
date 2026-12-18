import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

const failures = await scenarioOutcome(
  'session-failure-scenario.test-support.ts',
  'Bureau Temporal failures verified.',
);

test("reads a Temporal session's error as the failure a Weft run gives for it", () => {
  rethrow(failures);
});
