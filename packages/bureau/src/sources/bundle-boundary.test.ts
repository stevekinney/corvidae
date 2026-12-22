/**
 * COR-1702, COR-1762 — the subpath-only definition sources (the Node directory sources and the Bun
 * S3 object sources) stay out of Bureau's main entry. The import closure of `src/index.ts`,
 * followed through every relative import, export, and dynamic import (types included), holds the
 * contract types and `SourceConflictError`, and none of the directory or object constructors or
 * the file-system and object-store code behind them. Modeled on Cinder's
 * `json-editor.bundle-boundary.test.ts`.
 */
import { dirname, extname, resolve as resolvePath } from 'node:path';

import { describe, expect, test } from 'bun:test';
import ts from 'typescript';

const SOURCES_DIRECTORY = import.meta.dir;
const ENTRY = resolvePath(SOURCES_DIRECTORY, '..', 'index.ts');

function specifiersOf(source: string): string[] {
  // The scanner includes type imports and dynamic imports without constructing a syntax tree.
  return ts.preProcessFile(source, true, true).importedFiles.map(({ fileName }) => fileName);
}

/** The TypeScript file a relative specifier names, or `undefined` for a JSON or asset import. */
async function resolveLocal(fromFile: string, specifier: string): Promise<string | undefined> {
  const base = resolvePath(dirname(fromFile), specifier);
  if (extname(base) !== '' && extname(base) !== '.ts') return undefined;
  const candidates = extname(base) ? [base] : [`${base}.ts`, resolvePath(base, 'index.ts')];
  for (const candidate of candidates) {
    if (await Bun.file(candidate).exists()) return candidate;
  }
  throw new Error(`Could not resolve '${specifier}' from ${fromFile}`);
}

async function importClosure(entry: string): Promise<Set<string>> {
  const pending = [entry];
  const files = new Set<string>();
  while (pending.length > 0) {
    const filePath = pending.pop();
    if (filePath === undefined || files.has(filePath)) continue;
    files.add(filePath);
    for (const specifier of specifiersOf(await Bun.file(filePath).text())) {
      if (!specifier.startsWith('.')) continue;
      const resolved = await resolveLocal(filePath, specifier);
      if (resolved !== undefined) pending.push(resolved);
    }
  }
  return files;
}

const BROWSER_EXCLUDED_SOURCES = [
  'watched-directory.ts',
  'agent-file-operations.ts',
  'atomic-file-writer.ts',
  'directory-source.ts',
  'agent-file-directory.ts',
  'workflow-file-directory.ts',
  'safe-identifier.ts',
  'object-operations.ts',
  'polled-objects.ts',
  'object-source.ts',
  'agent-object-source.ts',
  'workflow-object-source.ts',
  'index.ts',
] as const;

describe('Bureau main entry — sources bundle boundary', () => {
  test('follows runtime and type dependencies without treating comments as imports', () => {
    const specifiers = specifiersOf(`
      import type { Schema } from './schema';
      export { load } from './loader';
      type Source = import('./contract').Source;
      const open = () => import('./dynamic');
      // import './not-a-dependency';
    `);
    expect(specifiers).toEqual(['./schema', './loader', './contract', './dynamic']);
  });

  test('reaches the contract types and SourceConflictError, and no directory or object source', async () => {
    const closure = await importClosure(ENTRY);
    expect(closure).toContain(ENTRY);
    expect(closure).toContain(resolvePath(SOURCES_DIRECTORY, 'definition-source.ts'));
    for (const name of BROWSER_EXCLUDED_SOURCES) {
      expect(closure.has(resolvePath(SOURCES_DIRECTORY, name)), name).toBe(false);
    }
  });

  test('the sources subpath reaches the directory and object constructors', async () => {
    const closure = await importClosure(resolvePath(SOURCES_DIRECTORY, 'index.ts'));
    for (const name of BROWSER_EXCLUDED_SOURCES) {
      expect(closure.has(resolvePath(SOURCES_DIRECTORY, name)), name).toBe(true);
    }
  });
});
