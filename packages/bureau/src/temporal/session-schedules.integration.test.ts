import { rethrow } from '@lostgradient/testing';
import { test } from 'bun:test';

import { scenarioOutcome } from './session-scenario-runner.test-support';

/** A section of the parity scenario, on a server of its own. */
const parity = (section: string) =>
  scenarioOutcome(
    'session-schedule-parity-scenario.test-support.ts',
    `Bureau Temporal schedule ${section} verified.`,
    section,
  );

const [schedules, contexts, unstartable, wedge, origin, lateness] = await Promise.all([
  scenarioOutcome(
    'session-schedule-scenario.test-support.ts',
    'Bureau Temporal schedules verified.',
  ),
  scenarioOutcome(
    'session-schedule-context-scenario.test-support.ts',
    'Bureau Temporal schedule contexts verified.',
  ),
  parity('unstartable'),
  parity('wedge'),
  parity('origin'),
  parity('lateness'),
]);

test('runs a repeating schedule on Temporal: each occurrence once, its controls, missed occurrences and a daylight-saving change', () => {
  rethrow(schedules);
});

test('continues the context a schedule names, or the chat its first run made, and lists each Bureau its own schedules', () => {
  rethrow(contexts);
});

test('refuses a run now into an archived or a deleted context as Weft does, and makes none when an occurrence comes due', () => {
  rethrow(unstartable);
});

test('fails an occurrence no session accepts, and its schedule still answers and cancels', () => {
  rethrow(wedge);
});

test("names each occurrence's schedule, fire and actor on its task, as Weft does", () => {
  rethrow(origin);
});

test('fires an occurrence before a pause that reaches its controller beside it', () => {
  rethrow(lateness);
});
