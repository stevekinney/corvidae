import { expect, test } from 'bun:test';

import { runRuntimeSmoke } from './runtime-smoke.ts';

test('operative runtime smoke', async () => {
  await runRuntimeSmoke();
  expect(true).toBe(true);
});
