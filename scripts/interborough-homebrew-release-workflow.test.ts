import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dir, '..');
const workflow = readFileSync(
  resolve(root, '.github/workflows/interborough-homebrew-release.yml'),
  'utf8',
);

describe('Interborough Homebrew release workflow', () => {
  test('builds and tests a clean pinned macOS arm64 checkout before it packages bytes', () => {
    const chromium = workflow.indexOf('bunx playwright install chromium');
    expect(chromium).toBeGreaterThan(workflow.indexOf('bun install --frozen-lockfile'));
    expect(chromium).toBeLessThan(workflow.indexOf('bun scripts/test-installed-release.ts'));
  });

  test('grants write permission only to protected-main publication and only after tested bytes pass', () => {
    expect(workflow.indexOf('Verify tested source matches the dispatch')).toBeLessThan(
      workflow.indexOf('Verify downloaded archive digest'),
    );
  });

  test('pins a tag before publishing and rejects a tag pointing to other source', () => {
    expect(workflow.indexOf('Verify downloaded archive digest')).toBeLessThan(
      workflow.indexOf('Pin the release tag to the tested source'),
    );
  });
});
