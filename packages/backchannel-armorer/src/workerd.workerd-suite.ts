import { expect, test } from 'bun:test';

import { runRuntimeSmoke } from './runtime-smoke.ts';

test('backchannel-armorer runtime smoke', async () => {
  runRuntimeSmoke();
  expect(true).toBe(true);
});
