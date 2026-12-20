import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { browserBatchPackages } from './browser-batch.ts';

test('selects package-owned suites without selecting unrelated browser commands', () => {
  const root = mkdtempSync(join(tmpdir(), 'browser-batch-'));
  try {
    for (const name of ['owner', 'unrelated']) {
      const directory = join(root, 'packages', name);
      mkdirSync(directory, { recursive: true });
      writeFileSync(
        join(directory, 'package.json'),
        JSON.stringify({ name, scripts: { 'test:browser': 'run' } }),
      );
    }
    mkdirSync(join(root, 'packages/owner/browser'));
    writeFileSync(join(root, 'packages/owner/browser/harness.ts'), '');
    expect(browserBatchPackages(root)).toEqual(['owner']);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
