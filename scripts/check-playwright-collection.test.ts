import { describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  collectionConfigurations,
  collectionResult,
  emptyConfigurations,
  prepareCommands,
} from './check-playwright-collection.ts';

describe('collectionResult', () => {
  test('passes a listing that collected tests and exited cleanly', () => {
    const output =
      'Listing tests:\n  [chromium] › a.playwright.ts:3:1 › a\nTotal: 1 test in 1 file\n';
    expect(collectionResult(0, output)).toEqual({ ok: true, summary: 'Total: 1 test in 1 file' });
  });

  test('fails a spec whose import does not resolve, naming the module', () => {
    const output = [
      "ResolveMessage: Cannot find module './overlay-fixture.ts' imported from /x/tests/a.playwright.ts",
      '',
      'Error: No tests found',
      'Listing tests:',
      'Total: 0 tests in 0 files',
    ].join('\n');
    const result = collectionResult(1, output);
    expect(result.ok).toBe(false);
    expect(result.ok ? '' : result.reason).toContain('./overlay-fixture.ts');
  });

  test('fails a load error even when the process exits zero', () => {
    const output = 'Error: boom\nTotal: 3 tests in 1 file\n';
    expect(collectionResult(0, output).ok).toBe(false);
  });

  test('fails a non-zero exit with no recognisable error', () => {
    expect(collectionResult(1, 'Total: 3 tests in 1 file\n').ok).toBe(false);
  });
});

describe('collectionConfigurations', () => {
  test('lists the root fixture configuration and each component package configuration', () => {
    const configurations = collectionConfigurations();
    expect(configurations[0]).toBe(
      'components/examples/browser/fixture-support/playwright.config.ts',
    );
    expect(configurations).toContain('components/chat/browser/playwright.config.ts');
    expect(configurations).toContain('components/editor/browser/playwright.config.ts');
    expect(configurations).toContain('components/terminal/browser/playwright.config.ts');
  });
});

describe('prepareCommands', () => {
  const sweeps = ['bun', 'components/examples/browser/fixture-support/scripts/prepare-sweeps.ts'];

  // A fresh checkout has none of the ignored files the specs read at module scope, and `--list`
  // starts no web server to write them. `prepare-sweeps.ts` writes them for a package with a sweep.
  test('leaves packages with a component sweep to the root step, and prepares the others', () => {
    const configurations = collectionConfigurations();
    const root = join(import.meta.dir, '..');
    const unswept = configurations
      .slice(1)
      .map((configuration) => dirname(configuration))
      .filter((browser) => !existsSync(join(root, browser, 'tests/components-sweep.playwright.ts')))
      .map((browser) => ['bun', `${browser}/harness.ts`, 'prepare']);
    expect(prepareCommands(configurations)).toEqual([sweeps, ...unswept]);
    for (const [, script] of [sweeps, ...unswept])
      expect(existsSync(join(root, script ?? ''))).toBe(true);
  });

  test('prepares every package itself when there is no root suite', () => {
    expect(prepareCommands(['components/toggle/browser/playwright.config.ts'])).toEqual([
      ['bun', 'components/toggle/browser/harness.ts', 'prepare'],
    ]);
  });
});

describe('emptyConfigurations', () => {
  test('names a configuration with no test in the listing', () => {
    const output = [
      'Listing tests:',
      '  [components/a/browser/playwright.config.ts#chromium] › tests/a.playwright.ts:3:1 › a',
      'Total: 1 test in 1 file',
    ].join('\n');
    expect(
      emptyConfigurations(
        ['components/a/browser/playwright.config.ts', 'components/b/browser/playwright.config.ts'],
        output,
      ),
    ).toEqual(['components/b/browser/playwright.config.ts']);
  });
});
