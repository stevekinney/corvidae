import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';
import { scenarioOutcome } from './session-scenario-runner.test-support';

const outcome = await scenarioOutcome(
  'session-schedule-receipt-scenario.test-support.ts',
  'Temporal schedule receipt continuation verified.',
);
test('keeps an exact-Run Update outcome across continue-as-new', () => rethrow(outcome));
