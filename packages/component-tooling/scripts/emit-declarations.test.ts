import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { dependencyLevels } from './emit-declarations.ts';

async function packages(
  root: string,
  graph: Record<string, Record<string, string[]>>,
): Promise<Record<string, string>> {
  const roots: Record<string, string> = {};
  for (const [name, fields] of Object.entries(graph)) {
    const directory = join(root, name);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, 'package.json'),
      JSON.stringify({
        name: `@x/${name}`,
        ...Object.fromEntries(
          Object.entries(fields).map(([field, names]) => [
            field,
            Object.fromEntries(names.map((dependency) => [`@x/${dependency}`, 'workspace:*'])),
          ]),
        ),
      }),
    );
    roots[name] = directory;
  }
  return roots;
}

describe('dependencyLevels', () => {
  test('puts a package after every package it depends on, and independent ones together', async () => {
    const root = await mkdtemp(join(tmpdir(), 'emit-levels-'));
    try {
      const roots = await packages(root, {
        leaf: {},
        other: {},
        middle: { dependencies: ['leaf'] },
        top: { dependencies: ['middle', 'other'], peerDependencies: ['leaf'] },
        'dev-only': { devDependencies: ['top'] },
        outside: { dependencies: ['not-in-the-set'] },
      });
      const levels = dependencyLevels(Object.values(roots)).map((level) =>
        level.map((directory) => relative(root, directory)),
      );
      // A development dependency is a test's, and the emit type-checks no test, so it orders nothing.
      expect(levels).toEqual([['leaf', 'other', 'dev-only', 'outside'], ['middle'], ['top']]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('places the members of a cycle without looping', async () => {
    const root = await mkdtemp(join(tmpdir(), 'emit-levels-'));
    try {
      const roots = await packages(root, {
        a: { dependencies: ['b'] },
        b: { dependencies: ['a'] },
      });
      const levels = dependencyLevels(Object.values(roots));
      expect(levels.flat()).toHaveLength(2);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
