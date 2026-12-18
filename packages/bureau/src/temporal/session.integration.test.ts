import { join } from 'node:path';

import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

// The bundled script runs from a temporary directory, so it takes the recorded history by path.
const scenario = await scenarioOutcome(
  'session-scenario.test-support.ts',
  'Bureau Temporal session verified.',
  join(import.meta.dir, 'fixtures', 'bureau-temporal-0.1.0-session-history.json'),
);

test('preserves owned Temporal sessions across whole steps, cancellation and replay', () => {
  rethrow(scenario);
});
