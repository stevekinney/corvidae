import { expect, test } from 'bun:test';

import * as protocol from './protocol/index.ts';
import { runRuntimeSmoke } from './runtime-smoke.ts';

test('armorer runtime smoke', async () => {
  await runRuntimeSmoke();
});

test('armorer protocol has exports', () => {
  expect(Object.keys(protocol).length).toBeGreaterThan(0);
});
