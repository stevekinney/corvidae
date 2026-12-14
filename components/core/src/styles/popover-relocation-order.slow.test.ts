import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { describe, expect, test } from 'bun:test';

/**
 * The slow half of `popover-relocation-order.test.ts`: it walks every stylesheet, module and
 * component under `src` to prove `popover/popover-surface.css` is imported by `components.css` and
 * by nothing else.
 */
const stylesDirectory = import.meta.dir;
const componentsStylesheet = resolve(stylesDirectory, 'components.css');
const surface = resolve(stylesDirectory, '../components', 'popover/popover-surface.css');
const IMPORT = /@import\s+(?:url\(\s*)?["']?([^"')\s]+\.css)["']?/g;

function importsOf(file: string): string[] {
  const source = readFileSync(file, 'utf8');
  return [...source.matchAll(IMPORT)].map((match) => resolve(dirname(file), match[1]!));
}

describe('popover surface stylesheet', () => {
  const entries = importsOf(componentsStylesheet);

  test('is imported once, by components.css, and by no other stylesheet or module', async () => {
    expect(entries.filter((entry) => entry === surface)).toHaveLength(1);
    const importers: string[] = [];
    for (const pattern of ['src/**/*.css', 'src/**/*.ts', 'src/**/*.svelte']) {
      for await (const file of new Bun.Glob(pattern).scan({
        cwd: resolve(stylesDirectory, '../..'),
        absolute: true,
      })) {
        if (/popover-relocation-order(?:\.slow)?\.test\.ts$/.test(file)) continue;
        const text = await Bun.file(file).text();
        if (text.includes('popover-surface.css')) importers.push(file);
      }
    }
    expect(importers).toEqual([componentsStylesheet]);
  });
});
