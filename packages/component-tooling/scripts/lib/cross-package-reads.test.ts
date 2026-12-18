import { readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { describe, expect, test } from 'bun:test';

import type { DerivedFamilies } from '../derive-families.ts';
import { FAMILIES_PATH, isTestFile, REPOSITORY_ROOT } from '../derive-families.ts';
import {
  componentsWorkspaceOf,
  readsThroughCinderSourceHelpers,
  relativePathReads,
  unreadableReads,
} from './cross-package-reads.ts';

describe('relativePathReads', () => {
  test('resolves a literal that leaves the file directory against the file', () => {
    const source = "readFileSync(join(import.meta.dir, '../../../../card/src/card.css'))";
    expect(relativePathReads(source, 'components/chip/src/components/chip/chip.test.ts')).toEqual([
      'components/card/src/card.css',
    ]);
  });

  test('ignores a literal that stays in the directory and an import of a sibling', () => {
    const source =
      "import x from './x.ts';\nconst css = readFileSync(join(import.meta.dir, 'x.css'));";
    expect(relativePathReads(source, 'components/chip/src/a.test.ts')).toEqual([]);
  });

  test('leaves out an import specifier only when asked, so a path read stays', () => {
    const source =
      "import a from '../card/card.svelte';\nconst b = await import('../chip/chip.svelte');\nexport { c } from '../tag/tag.ts';\nconst css = readFileSync(new URL('../skeleton/skeleton.css', import.meta.url));";
    const file = 'components/core/src/components/chip/chip.test.ts';
    expect(relativePathReads(source, file)).toHaveLength(4);
    expect(relativePathReads(source, file, { skipImports: true })).toEqual([
      'components/core/src/components/skeleton/skeleton.css',
    ]);
  });

  test('names the directory before a template expression or a glob', () => {
    const source = 'const a = `../../card/${name}/x.css`; const b = "../../*/y.css";';
    expect(relativePathReads(source, 'components/chip/src/a.test.ts')).toEqual([
      'components',
      'components/card',
    ]);
  });
});

describe('readsThroughCinderSourceHelpers', () => {
  const helper = '@lostgradient/component-tooling/test/cinder-source.test-support.ts';

  test('flags every helper that finds a file by name', () => {
    for (const name of ['cinderSource', 'cinderPath', 'cinderSourceDirectories']) {
      expect(readsThroughCinderSourceHelpers(`import { ${name} } from '${helper}';`)).toBe(true);
    }
    expect(
      readsThroughCinderSourceHelpers(`import { type X, cinderPath as find } from '${helper}';`),
    ).toBe(true);
  });

  test('allows the helper that only reads its argument', () => {
    expect(
      readsThroughCinderSourceHelpers(
        `import { componentStylesheetImportIndex } from '${helper}';`,
      ),
    ).toBe(false);
  });
});

describe('unreadableReads', () => {
  test('lists each unreadable path, then the helpers', () => {
    const source = `import { cinderSource } from 'x/cinder-source.test-support.ts';\nconst a = '../../../../card/src/a.css';`;
    expect(
      unreadableReads(source, 'components/chip/src/components/chip/a.test.ts', () => false),
    ).toEqual(['components/card/src/a.css', 'cinder-source.test-support helpers']);
  });
});

describe('a family test', () => {
  const families = JSON.parse(readFileSync(FAMILIES_PATH, 'utf8')) as DerivedFamilies;

  test('reads no file of a workspace its package does not declare', () => {
    const offenders: string[] = [];
    for (const [name, entry] of Object.entries(families.packages)) {
      if (entry.kind !== 'family') continue;
      const root = join(REPOSITORY_ROOT, 'components', name);
      const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
        dependencies?: Record<string, string>;
        devDependencies?: Record<string, string>;
      };
      const declared = new Set(
        Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })
          .filter((dependency) => dependency.startsWith('@lostgradient/'))
          .map((dependency) => dependency.slice('@lostgradient/'.length)),
      );
      for (const path of new Bun.Glob('src/**/*.{ts,svelte}').scanSync({ cwd: root })) {
        if (!isTestFile(path)) continue;
        const file = relative(REPOSITORY_ROOT, join(root, path));
        const reads = unreadableReads(readFileSync(join(root, path), 'utf8'), file, (read) => {
          const target = componentsWorkspaceOf(read);
          return target === undefined || target === name || declared.has(target);
        });
        if (reads.length > 0) offenders.push(`${file}: ${reads.join(', ')}`);
      }
    }
    // A test that does is moved to components/examples (`extract-families.ts reads`), which
    // depends on every family through core; Turborepo cannot see the dependency otherwise.
    expect(offenders).toEqual([]);
  });
});
