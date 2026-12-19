import { expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { outcomeOf, rethrow } from '../../../../../scripts/module-scope-scenario.test-support.ts';
import { sharedFixtureLayout } from './prepare-manifest.ts';

const coldLayout = await outcomeOf(async () => {
  const root = mkdtempSync(join(tmpdir(), 'fixture-layout-'));
  try {
    const core = join(root, 'components/core');
    const browser = join(root, 'components/examples/browser');
    mkdirSync(core, { recursive: true });
    mkdirSync(browser, { recursive: true });
    mkdirSync(join(root, 'packages'));
    writeFileSync(join(core, 'package.json'), JSON.stringify({ name: '@lostgradient/cinder' }));
    writeFileSync(
      join(root, 'components/examples/package.json'),
      JSON.stringify({ name: '@lostgradient/examples' }),
    );
    const metadata = join(core, '.metadata/components.json');
    expect(existsSync(metadata)).toBe(false);
    const layout = await sharedFixtureLayout(browser, async () => {
      mkdirSync(join(core, '.metadata'));
      writeFileSync(metadata, JSON.stringify({ components: [] }));
      return true;
    });
    expect(layout.repositoryRoot).toBe(root);
    expect(existsSync(metadata)).toBe(true);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('generates missing metadata before discovering the fixture roots', () => rethrow(coldLayout));
