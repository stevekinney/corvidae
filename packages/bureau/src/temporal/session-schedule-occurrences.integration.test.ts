import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

const occurrences = await scenarioOutcome(
  'session-schedule-parity-scenario.test-support.ts',
  'Bureau Temporal schedule occurrences verified.',
  'occurrences',
);

test("announces and records each occurrence's attempt, skip, miss, fire and end as Weft does", () => {
  rethrow(occurrences);
});
