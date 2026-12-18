import { rethrow } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

import { workerScenarioOutcome } from './session-scenario-runner.test-support';

const tasks = await workerScenarioOutcome(
  'session-tasks-scenario',
  'Bureau Temporal tasks verified.',
);

for (const name of [
  'lists Temporal sessions through bureau.tasks',
  'audits Temporal start, cancel and review decisions',
  'keeps Temporal tasks with their owner',
  'lists Temporal tasks after a host restart',
  'continues a Temporal context through bureau.tasks.start',
  "keeps a Temporal decision's surface",
  'keeps a waiting Temporal session off bureau.attention as Weft does',
]) {
  test(name, () => {
    rethrow(tasks.outcome);
    expect(tasks.verified).toContain(name);
  });
}
