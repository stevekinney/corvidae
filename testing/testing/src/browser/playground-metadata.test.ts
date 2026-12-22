import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { coldCatalog, mayNeedColdCatalog } from './playground-metadata.ts';

const core = {
  task: 'metadata',
  taskId: '@lostgradient/cinder#metadata',
  command: 'bun generate.ts',
  cache: { status: 'MISS' },
};
const family = { ...core, taskId: '@lostgradient/button#metadata' };

test('batch a complete cold catalog while ignoring transit nodes without commands', () => {
  expect(coldCatalog({ tasks: [core, family, { command: '<NONEXISTENT>' }] })).toBe(true);
  expect(coldCatalog({ tasks: [family] })).toBe(false);
  expect(coldCatalog({ tasks: [core, { ...family, cache: { status: 'HIT' } }] })).toBe(false);
  expect(coldCatalog({ tasks: [{ ...core, cache: { status: 'HIT' } }, family] })).toBe(false);
});

test('unknown plan data never establishes a cold catalog', () => {
  for (const plan of [
    null,
    {},
    { tasks: [] },
    { tasks: [null] },
    { tasks: [core, {}] },
    { tasks: [{ ...core, cache: {} }] },
  ])
    expect(coldCatalog(plan)).toBe(false);
});

test('plan only when the checkout has no local catalog or cache entries to restore', () => {
  const root = mkdtempSync(join(tmpdir(), 'catalog-cache-'));
  try {
    const owner = join(root, 'components/core');
    mkdirSync(join(owner, 'scripts'), { recursive: true });
    writeFileSync(join(owner, 'scripts/ensure-cinder-generated.ts'), '');
    const environment = { TURBO_CACHE_DIR: 'custom-cache' };
    expect(mayNeedColdCatalog(root, environment)).toBe(true);
    expect(mayNeedColdCatalog(root, { ...environment, TURBO_FORCE: 'true' })).toBe(false);
    const cache = join(root, environment.TURBO_CACHE_DIR);
    mkdirSync(cache);
    expect(mayNeedColdCatalog(root, environment)).toBe(true);
    writeFileSync(join(cache, 'entry'), '');
    expect(mayNeedColdCatalog(root, environment)).toBe(false);
    const catalog = join(owner, '.metadata');
    mkdirSync(catalog);
    writeFileSync(join(catalog, 'components.json'), '{}');
    expect(mayNeedColdCatalog(root, {})).toBe(false);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
