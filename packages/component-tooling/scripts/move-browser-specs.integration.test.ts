import { expect, test } from 'bun:test';
import { resolve } from 'node:path';

import { runWithHangGuard } from '../../../testing/testing/src/hang-guard.ts';

const root = resolve(import.meta.dirname, '../../..');
const result = await runWithHangGuard(
  ['bun', 'packages/component-tooling/scripts/place-browser-specs.ts', '--check'],
  { cwd: root },
);

test('every tracked fixture-suite file has one destination or is consumed by the move', () => {
  expect(result.exitCode).toBe(0);
  expect(result.stdout.toString()).toContain('placement.json holds:');
});
