import { describe, expect, test } from 'bun:test';

import {
  runWorkerConformance,
  workerConformanceScenarios,
} from '@lostgradient/backchannel/worker-testing';

import { createWorkerHostSubject, type Hears } from './worker-conformance.test-support.ts';

const names = workerConformanceScenarios.map(({ name }) => name);

describe('the Worker host under the conformance kit', () => {
  test.each([
    'at-a-heartbeat',
    'by-a-tick-during-revoke',
    'by-revalidating-during-revoke',
  ] satisfies Hears[])('passes every scenario when it hears of a revocation %s', async (hears) => {
    for (const order of [names, names.toReversed(), names, names.toReversed()]) {
      const results = await runWorkerConformance(
        (environment) => createWorkerHostSubject(environment, hears),
        { scenarios: order },
      );
      expect(results).toEqual(order.map((scenario) => ({ scenario, passed: true })));
    }
  });
});
