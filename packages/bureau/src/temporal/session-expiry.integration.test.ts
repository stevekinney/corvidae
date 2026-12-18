import { rethrow } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

import { workerScenarioOutcome } from './session-scenario-runner.test-support';

const expiry = await workerScenarioOutcome(
  'session-expiry-scenario',
  'Bureau Temporal approval expiry verified.',
  'lapse',
);

for (const name of [
  'expires a held Temporal approval at its binding',
  'ends a Temporal Run whose approvals all expired',
]) {
  test(name, () => {
    rethrow(expiry.outcome);
    expect(expiry.verified).toContain(name);
  });
}
