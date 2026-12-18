import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

const contexts = await scenarioOutcome(
  'session-context-scenario.test-support.ts',
  'Bureau Temporal contexts verified.',
);

test('continues, reads and changes an owned Temporal context as a Weft-backed Bureau does', () => {
  rethrow(contexts);
});
