import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { crossPackageReadOffenders, READS_EVERYTHING } from '../check-cross-package-reads.ts';
import { REPOSITORY_ROOT } from '../derive-families.ts';
import {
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

  test('resolves a segmented join the way it resolves a literal', () => {
    const file = 'components/chip/src/components/chip/chip.test.ts';
    expect(
      relativePathReads("join(import.meta.dir, '..', '..', '..', '..', 'badge', 'src')", file),
    ).toEqual(['components/badge/src']);
    // The `'../..'` literal alone names the directory two levels up, which the run continues.
    expect(relativePathReads("resolve(HERE, '../..', 'tag', 'tag.css')", file)).toEqual([
      'components/chip/src',
      'components/chip/src/tag/tag.css',
    ]);
    // A join that stays below the file's directory leaves nothing to read.
    expect(relativePathReads("join(import.meta.dir, 'fixtures', 'a.css')", file)).toEqual([]);
  });

  test('names a workspace anchored at the repository root only when asked', () => {
    const file = 'components/chip/src/components/chip/chip.test.ts';
    const source = [
      "const a = join(repositoryRoot, 'components', 'tokens', 'src', 'tokens.css');",
      "const b = readFileSync('components/button/src/button.css');",
      'const c = `${repositoryRoot}/components/card/src/card.css`;',
    ].join('\n');
    expect(relativePathReads(source, file)).toEqual([]);
    expect(relativePathReads(source, file, { anchored: true })).toEqual([
      'components/button/src/button.css',
      'components/card/src/card.css',
      'components/tokens/src/tokens.css',
    ]);
  });

  test('reads nothing from a comment', () => {
    const file = 'components/chip/src/a.test.ts';
    const source = [
      '// see `components/button/src/button.css` and ../../button/x.css',
      '/**',
      ' * join(root, "components", "tokens") and "../../card/card.css"',
      ' */',
      'const a = 1;',
    ].join('\n');
    expect(relativePathReads(source, file, { anchored: true })).toEqual([]);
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

describe('a components workspace test', () => {
  const workspaces = [
    ...new Bun.Glob('*/package.json').scanSync({ cwd: join(REPOSITORY_ROOT, 'components') }),
  ]
    .map((path) => path.slice(0, path.indexOf('/')))
    .toSorted();

  test('reads no file of a workspace its package does not declare', () => {
    // A test that does is moved to components/examples (`extract-families.ts reads`), which
    // depends on every family through core, or its workspace declares the dependency; Turborepo
    // cannot see the dependency otherwise.
    const offenders = workspaces.flatMap((workspace) => crossPackageReadOffenders(workspace));
    const familyMap = JSON.parse(
      readFileSync(join(REPOSITORY_ROOT, 'packages/component-tooling/families.json'), 'utf8'),
    ) as { layers: string[][] };
    expect(familyMap.layers.flat().filter((family) => !workspaces.includes(family))).toEqual([]);
    expect(offenders).toEqual([]);
  });

  test("runs the check in its workspace's lint lane, so a change to the workspace runs it", () => {
    const missing = workspaces.filter((workspace) => {
      if (READS_EVERYTHING.has(workspace)) return false;
      const manifest = JSON.parse(
        readFileSync(join(REPOSITORY_ROOT, 'components', workspace, 'package.json'), 'utf8'),
      ) as { scripts?: Record<string, string> };
      return manifest.scripts?.['lint']?.includes('check-cross-package-reads.ts') !== true;
    });
    expect(missing).toEqual([]);
  });

  test('is caught reading a sibling by a path no declaration covers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'cross-package-reads-'));
    try {
      for (const name of ['reader', 'sibling', 'declared']) {
        await mkdir(join(root, 'components', name, 'src'), { recursive: true });
        await writeFile(join(root, 'components', name, 'src', 'x.css'), '.x {}\n');
        await writeFile(
          join(root, 'components', name, 'package.json'),
          JSON.stringify({
            name: `@lostgradient/${name}`,
            ...(name === 'reader' ? { devDependencies: { '@lostgradient/declared': 'x' } } : {}),
          }),
        );
      }
      const test = [
        "readFileSync(join(import.meta.dir, '..', '..', 'sibling', 'src', 'x.css'));",
        "readFileSync('components/sibling/src/x.css');",
        "readFileSync(join(root, 'components', 'sibling', 'src', 'x.css'));",
        "readFileSync(new URL('../../declared/src/x.css', import.meta.url));",
      ].join('\n');
      await writeFile(join(root, 'components', 'reader', 'src', 'x.test.ts'), test);
      const offenders = crossPackageReadOffenders('reader', root);
      expect(offenders).toHaveLength(1);
      expect(offenders[0]).toContain('components/sibling/src');
      expect(offenders[0]).not.toContain('declared');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
