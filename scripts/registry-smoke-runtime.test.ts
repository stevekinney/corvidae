import { expect, test } from 'bun:test';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

import {
  readWorkspaceManifests,
  registrySmokeRuntime,
  registrySmokeRuntimeOf,
} from './registry-smoke-runtime.ts';

const root = join(import.meta.dir, '..');
const manifests = readWorkspaceManifests(root);
const transpiler = new Bun.Transpiler({ loader: 'ts' });

/** The file a relative specifier names from `from`, or null when it is not a source file here. */
function resolveRelative(from: string, specifier: string): string | null {
  const base = resolve(dirname(from), specifier);
  const stem = base.replace(/\.js$/u, '');
  for (const candidate of [base, `${stem}.ts`, join(base, 'index.ts')]) {
    if (candidate.endsWith('.ts') && existsSync(candidate)) return candidate;
  }
  return null;
}

/** Whether `entry` or any relative module it statically imports imports a `bun:` module. */
function importsBunModule(entry: string): boolean {
  const pending = [entry];
  const seen = new Set<string>();
  for (const file of pending) {
    if (seen.has(file)) continue;
    seen.add(file);
    for (const found of transpiler.scanImports(readFileSync(file, 'utf8'))) {
      if (found.kind !== 'import-statement') continue;
      if (found.path.startsWith('bun:')) return true;
      if (found.path.startsWith('.')) {
        const next = resolveRelative(file, found.path);
        if (next !== null) pending.push(next);
      }
    }
  }
  return false;
}

test('every workspace manifest resolves to a runtime, and a misspelled one is refused', () => {
  expect(manifests.length).toBeGreaterThan(10);
  for (const { manifest } of manifests) {
    expect(['bun', 'node']).toContain(registrySmokeRuntime(manifest));
  }
  expect(() => registrySmokeRuntime({ name: 'x', registrySmokeRuntime: 'Bun' })).toThrow(/"Bun"/u);
});

test('a package whose root entry imports a bun: module declares the bun runtime', () => {
  const undeclared: string[] = [];
  for (const { directory, manifest } of manifests) {
    const exportsField = manifest['exports'];
    const rootEntry =
      typeof exportsField === 'object' && exportsField !== null
        ? (exportsField as Record<string, unknown>)['.']
        : undefined;
    if (typeof rootEntry !== 'string' || !rootEntry.endsWith('.ts')) continue;
    if (importsBunModule(join(directory, rootEntry)) && registrySmokeRuntime(manifest) !== 'bun') {
      undeclared.push(String(manifest['name']));
    }
  }
  expect(undeclared).toEqual([]);
});

test('the script reads the declaration from the real workspace and rejects an unknown package', () => {
  expect(registrySmokeRuntimeOf(root, '@lostgradient/workerd-testing')).toBe('bun');
  expect(() => registrySmokeRuntimeOf(root, '@lostgradient/not-a-package')).toThrow(
    /No workspace/u,
  );
});
