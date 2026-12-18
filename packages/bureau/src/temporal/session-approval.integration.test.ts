import { rethrow } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

import { workerScenarioOutcome } from './session-scenario-runner.test-support';

const approvals = await workerScenarioOutcome(
  'session-approval-scenario',
  'Bureau Temporal approvals verified.',
);

for (const name of [
  'holds a Temporal tool call for approval and runs it once after the owner approves',
  'settles Temporal approval decisions as Weft does',
  'keeps a pending Temporal approval across a Worker restart',
  'carries session taint across a Temporal approval wait',
]) {
  test(name, () => {
    rethrow(approvals.outcome);
    expect(approvals.verified).toContain(name);
  });
}
