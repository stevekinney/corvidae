import { rethrow } from '@lostgradient/testing';
import { expect, test } from 'bun:test';

import { workerScenarioOutcome } from './session-scenario-runner.test-support';

const reviews = await workerScenarioOutcome(
  'session-reviews-scenario',
  'Bureau Temporal reviews verified.',
);

for (const name of [
  'lists Temporal reviews through bureau.reviews',
  'decides a Temporal review through bureau.reviews',
  'keeps Temporal reviews with their owner',
  'leaves a decided or expired Temporal review out of the list',
  'lists Temporal reviews after a host restart',
]) {
  test(name, () => {
    rethrow(reviews.outcome);
    expect(reviews.verified).toContain(name);
  });
}
