import { expect, test } from 'bun:test';

import { runRuntimeSmoke } from './runtime-smoke.ts';

test('memory runtime smoke', async () => {
  runRuntimeSmoke();
  expect(true).toBe(true);
});
