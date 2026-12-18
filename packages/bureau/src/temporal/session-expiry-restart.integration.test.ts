import { rethrow } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

import { workerScenarioOutcome } from './session-scenario-runner.test-support';

const expiry = await workerScenarioOutcome(
  'session-expiry-scenario',
  'Bureau Temporal approval expiry verified.',
  'restart',
);

test("keeps a Temporal approval's expiry across a Worker restart", () => {
  rethrow(expiry.outcome);
  expect(expiry.verified).toContain("keeps a Temporal approval's expiry across a Worker restart");
});
