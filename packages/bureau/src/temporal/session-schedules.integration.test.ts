import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

const [schedules, contexts] = await Promise.all([
  scenarioOutcome(
    'session-schedule-scenario.test-support.ts',
    'Bureau Temporal schedules verified.',
  ),
  scenarioOutcome(
    'session-schedule-context-scenario.test-support.ts',
    'Bureau Temporal schedule contexts verified.',
  ),
]);

test('runs a repeating schedule on Temporal: each occurrence once, its controls, missed occurrences and a daylight-saving change', () => {
  rethrow(schedules);
});

test('continues the context a schedule names, or the chat its first run made, and lists each Bureau its own schedules', () => {
  rethrow(contexts);
});
