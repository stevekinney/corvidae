import { test } from 'bun:test';

import { runRuntimeSmoke } from './runtime-smoke.ts';

test('operative-openrouter runtime smoke', async () => {
  await runRuntimeSmoke(globalThis.fetch);
});
