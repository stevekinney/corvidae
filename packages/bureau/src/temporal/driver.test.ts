import { expect, it } from 'bun:test';

import { createTemporalBureauExecution } from './driver';

const operations = {
  start: 'supported',
  input: 'supported',
  wait: 'supported',
  cancel: 'supported',
  result: 'supported',
  review: 'supported',
  schedule: 'supported',
  goal: 'unverified',
} as const;

const features = {
  memory: 'unsupported',
  guardrails: 'unsupported',
  toolApproval: 'unsupported',
  expiringWait: 'unsupported',
  recurringSchedule: 'unsupported',
  childAgents: 'unsupported',
  tasks: 'unsupported',
  existingContext: 'unsupported',
} as const;

// The driver reads its capabilities without calling Temporal, so the client is an empty double.
const client = { workflow: {}, schedule: {} } as never;

it('reports every feature key unsupported and keeps the operation keys on the Temporal driver', () => {
  const withoutGoals = createTemporalBureauExecution({
    client,
    taskQueue: 'queue',
    resolveAgent: () => undefined,
  })('scope');
  expect(withoutGoals.capabilities).toEqual({
    ...operations,
    goalAttempt: 'unsupported',
    ...features,
  });

  const withGoals = createTemporalBureauExecution({
    client,
    taskQueue: 'queue',
    resolveAgent: () => undefined,
    authorizeGoalAttempt: () => undefined,
  })('scope');
  expect(withGoals.capabilities).toEqual({ ...operations, goalAttempt: 'supported', ...features });
});
