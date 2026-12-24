import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, expect, test } from 'bun:test';

import { runWithHangGuard } from '@lostgradient/testing/hang-guard';

const root = await mkdtemp(join(tmpdir(), 'emit-progress-'));
afterAll(() => rm(root, { recursive: true, force: true }));
const packageRoots = ['first', 'second'].map((name) => join(root, name));
for (const packageRoot of packageRoots) {
  await Bun.write(join(packageRoot, 'src/index.ts'), 'export const value = 1;\n');
  await Bun.write(join(packageRoot, 'tsconfig.browser.json'), '{"include":["src"]}');
}
const result = await runWithHangGuard(
  [process.execPath, join(import.meta.dir, 'emit-declarations.ts'), ...packageRoots],
  { cwd: root, outputIsProgress: true },
);

test('emitting several packages reports each one as it finishes', () => {
  const reported = result.stderr.toString();
  expect(result.exitCode, reported).toBe(0);
  for (const packageRoot of packageRoots) {
    expect(reported).toContain(`declarations: ${packageRoot}\n`);
  }
});
