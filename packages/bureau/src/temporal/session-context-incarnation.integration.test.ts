import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

const incarnations = await scenarioOutcome(
  'session-context-incarnation-scenario.test-support.ts',
  'Bureau Temporal context incarnations verified.',
);

test('leaves a Temporal context started again since untouched by a stale change', () => {
  rethrow(incarnations);
});
