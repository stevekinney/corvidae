import { test } from 'bun:test';

import { runRuntimeSmoke } from './runtime-smoke.ts';

test('operative-gemini runtime smoke', async () => {
  await runRuntimeSmoke(globalThis.fetch);
});
