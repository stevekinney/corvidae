/**
 * The `~/` alias reaches every consumer of import text (COR-2730). The compilers read it from
 * `tsconfig.json`; the tests and guards that follow imports by reading source text resolve it with
 * `specifier-resolution.ts`. These tests fail when the two disagree, or when a source file names an
 * aliased path that does not exist.
 */
import { Glob } from 'bun';
import { describe, expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { routes } from '~/src/application/routes.ts';
import {
  APPLICATION_ROOT,
  isLocalSpecifier,
  resolveLocalSpecifier,
} from './specifier-resolution.ts';

const SPECIFIER = /(?:\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(~\/[^'"\n]*)\1/g;

/** The `~/` specifiers a directory of source names, by file. */
async function aliasedSpecifiersIn(directory: string): Promise<Map<string, string[]>> {
  const found = new Map<string, string[]>();
  for await (const path of new Glob('**/*.{ts,svelte}').scan({
    cwd: join(APPLICATION_ROOT, directory),
  })) {
    // A test names synthetic sources in its strings; the files that ship are the ones to read.
    if (/\.test\./.test(path)) continue;
    const file = join(APPLICATION_ROOT, directory, path);
    const specifiers = [...readFileSync(file, 'utf8').matchAll(SPECIFIER)].map(
      (match) => match[2]!,
    );
    if (specifiers.length > 0) found.set(file, specifiers);
  }
  return found;
}

describe('the application alias', () => {
  test('resolves to the file the toolchain resolves, from any importing directory', () => {
    for (const [importer, specifier] of [
      [join(APPLICATION_ROOT, 'src/routes/chat/x.ts'), '~/src/lib/agent-label.ts'],
      [join(APPLICATION_ROOT, 'src/application/x.ts'), '~/src/lib/agent-label.ts'],
      [join(APPLICATION_ROOT, 'tests/e2e/x.ts'), '~/fixtures/sample-now.ts'],
    ] as const) {
      expect(resolveLocalSpecifier(importer, specifier), specifier).toBe(
        Bun.resolveSync(specifier, dirname(importer)),
      );
    }
  });

  test('is told from a relative specifier and from a package name', () => {
    expect(isLocalSpecifier('~/src/lib/format/clock.ts')).toBe(true);
    expect(isLocalSpecifier('../lib/format/clock.ts')).toBe(true);
    expect(isLocalSpecifier('svelte')).toBe(false);
    expect(() => resolveLocalSpecifier('/x/y.ts', 'svelte')).toThrow();
  });

  test('names a file that exists in every import in src/routes and src/application', async () => {
    for (const directory of ['src/routes', 'src/application']) {
      const found = await aliasedSpecifiersIn(directory);
      // Both areas import across areas by the alias, so a resolver that cannot read it fails here.
      expect(found.size, directory).toBeGreaterThan(0);
      for (const [file, specifiers] of found) {
        for (const specifier of specifiers) {
          const path = resolveLocalSpecifier(file, specifier);
          expect(existsSync(path), `${file} imports ${specifier}`).toBe(true);
        }
      }
    }
  });

  test('is how the route table loads its components', () => {
    const source = readFileSync(join(APPLICATION_ROOT, 'src/application/routes.ts'), 'utf8');
    expect(routes.length).toBeGreaterThan(0);
    const loads = [...source.matchAll(/\bimport\(\s*(["'])([^"']+)\1\s*\)/g)];
    expect(loads.length).toBeGreaterThan(0);
    for (const [, , specifier] of loads) {
      expect(specifier!.startsWith('~/'), specifier).toBe(true);
      expect(
        existsSync(resolveLocalSpecifier(join(APPLICATION_ROOT, 'src/x.ts'), specifier!)),
      ).toBe(true);
    }
  });
});
