import type { LaneFixture } from './conformance-inference-fixtures.ts';

/** An agent harness: a task in, a stream of progress out, one provider call per step of its own loop. */
export const harnessFixture: LaneFixture = {
  lane: 'harness',
  content: (mode) => `harness-task-${mode} plan build verify`,
  units: 2,
  invoke: (adapter, context, content) => adapter.harness?.(context, { task: content, steps: 2 }),
};
