import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { cinderSourceDirectories } from '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

/**
 * The slow half of `popover-relocation-order.test.ts`: it walks every stylesheet, module and
 * component under `src` to prove `popover/popover-surface.css` is imported by `components.css` and
 * by nothing else.
 */
const componentsStylesheet = resolve(import.meta.dir, 'components.css');
const IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s]+\.css)["']?/g;

/**
 * Each stylesheet `file` imports, by its path below a Cinder `components` directory: core imports
 * its own by relative path and a family workspace's by package, and each names the same file.
 */
function importsOf(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  return [...source.matchAll(IMPORT)].map((match) => match[1]!.replace(/^.*?components\//, ''));
}

describe('popover surface stylesheet', () => {
  const entries = importsOf(componentsStylesheet);

  test('is imported once, by components.css, and by no other stylesheet or module', async () => {
    expect(entries.filter((entry) => entry === 'popover/popover-surface.css')).toHaveLength(1);
    const importers: string[] = [];
    // Core's `src` and each family workspace's.
    for (const source of cinderSourceDirectories()) {
      for await (const file of new Bun.Glob('**/*.{css,ts,svelte}').scan({
        cwd: source,
        absolute: true,
      })) {
        if (/popover-relocation-order(?:\.slow)?\.test\.ts$/.test(file)) continue;
        const text = await Bun.file(file).text();
        if (text.includes('popover-surface.css')) importers.push(file);
      }
    }
    // The popover family's own entry stylesheet lists every stylesheet of the family, in order.
    const familyEntry = resolve(import.meta.dir, '../../../popover/src/styles/index.css');
    expect(importers.toSorted()).toEqual([componentsStylesheet, familyEntry].toSorted());
  });
});
