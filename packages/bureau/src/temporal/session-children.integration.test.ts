import { rethrow } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

import { workerScenarioOutcomeOn } from './session-scenario-runner.test-support';

const children = await workerScenarioOutcomeOn(
  'session-child-worker',
  'session-child-scenario',
  'Bureau Temporal child agents verified.',
);

for (const name of [
  'delegates to a Temporal child agent and returns its result',
  'cancels and settles Temporal child agents as Weft does',
  'starts a Temporal child once across retries and Worker restarts',
  'carries taint between a Temporal parent and its child',
  'keeps Temporal child agents with their owner',
  "enforces Weft's delegation limits on Temporal children",
  'asks approval for Temporal child-run calls as Weft does',
  "writes Weft's child audit entries on Temporal",
  'offers a held call while a Temporal parent waits on its child',
]) {
  test(name, () => {
    rethrow(children.outcome);
    expect(children.verified).toContain(name);
  });
}
