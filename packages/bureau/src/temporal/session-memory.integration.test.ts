import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

const memory = await scenarioOutcome(
  'session-memory-scenario.test-support.ts',
  'Bureau Temporal memory verified.',
);

test('recalls and remembers governed memory in the owner partition across Temporal sessions', () => {
  rethrow(memory);
});
