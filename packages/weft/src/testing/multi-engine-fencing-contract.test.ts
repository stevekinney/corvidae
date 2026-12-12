import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { FENCING_BACKENDS, registeredFencingPairs } from './multi-engine-fencing.test-support.ts';

/**
 * The operating contract advertises multi-engine use only for a storage adapter and ownership
 * mode a multi-engine fencing fixture runs (COR-3053). Neither list is copied here: the
 * advertised rows come from the contract's table and the proven pairs from the fixtures' registry,
 * whose entries name the fixture each backend runs in (Bun SQLite in Weft, Postgres in
 * `testing/weft-postgres`).
 */

const packageDirectory = join(import.meta.dir, '../..');
const repositoryRoot = join(packageDirectory, '../..');
const contractPath = join(packageDirectory, 'documentation/reference/operating-contract.md');

type Row = { adapter: string; mode: string; use: string; evidence: string };

/** The table under the contract's "Multi-engine ownership" heading. */
function documentedRows(source: string): Row[] {
  const lines = source.split('\n');
  const start = lines.findIndex((line) => /^#{2,}\s+Multi-engine ownership\s*$/u.test(line));
  if (start === -1)
    throw new Error('The operating contract has no "Multi-engine ownership" heading.');
  const rows: Row[] = [];
  let header: string[] | undefined;
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/u.test(line)) break;
    if (!line.startsWith('|')) {
      if (header !== undefined) break;
      continue;
    }
    const cells = line
      .slice(1, line.lastIndexOf('|'))
      .split('|')
      .map((cell) => cell.trim());
    if (header === undefined) {
      header = cells;
      continue;
    }
    if (cells.every((cell) => /^:?-+:?$/u.test(cell))) continue;
    const adapter = /^`([^`]+)`$/u.exec(cells[0] ?? '')?.[1];
    const mode = /^`'([^`']+)'`$/u.exec(cells[1] ?? '')?.[1];
    if (adapter === undefined || mode === undefined) throw new Error(`Unreadable row: ${line}`);
    rows.push({ adapter, mode, use: cells[2] ?? '', evidence: cells[3] ?? '' });
  }
  return rows;
}

function advertisedPairs(rows: Row[]): string[] {
  return rows.filter((row) => row.use.startsWith('Advertised')).map(pairOf);
}

function pairOf(row: Row): string {
  return `${row.adapter} ${row.mode}`;
}

describe('multi-engine ownership contract', () => {
  const rows = documentedRows(readFileSync(contractPath, 'utf8'));

  test('advertises exactly the adapter and mode pairs the fencing fixture runs', () => {
    expect(advertisedPairs(rows).toSorted()).toEqual(registeredFencingPairs().toSorted());
  });

  test("cites its backend's fixture for every advertised row and no fixture for the others", () => {
    for (const row of rows) {
      const advertised = row.use.startsWith('Advertised');
      const entry = Object.values(FENCING_BACKENDS).find(({ adapter }) => adapter === row.adapter);
      const cited = /multi-engine-fencing[\w-]*\.integration\.test\.ts/u.exec(row.evidence)?.[0];
      expect({ row: pairOf(row), cited }).toEqual({
        row: pairOf(row),
        cited: advertised && entry !== undefined ? basename(entry.fixture) : undefined,
      });
      if (!advertised) expect(row.use).toStartWith('Not advertised');
    }
  });

  test('runs each registered backend in the fixture the registry names', () => {
    for (const [backend, { fixture }] of Object.entries(FENCING_BACKENDS)) {
      const path = join(repositoryRoot, fixture);
      expect({ fixture, exists: existsSync(path) }).toEqual({ fixture, exists: true });
      const source = readFileSync(path, 'utf8');
      expect(source).toContain('defineFencingSuite({');
      expect(source).toContain(`backend: '${backend}'`);
    }
  });

  test('lists each adapter once per fencing mode', () => {
    const pairs = rows.map(pairOf);
    expect(new Set(pairs).size).toBe(pairs.length);
    const adapters = new Set(rows.map((row) => row.adapter));
    for (const adapter of adapters) {
      expect(
        rows
          .filter((row) => row.adapter === adapter)
          .map((row) => row.mode)
          .toSorted(),
      ).toEqual(['lease', 'workflow-lease']);
    }
  });

  test('lists every storage adapter that can report conditionalBatch', () => {
    const listed = [...new Set(rows.map((row) => row.adapter))].toSorted();
    expect(listed).toEqual(conditionalBatchAdapters().toSorted());
  });
});

/** A directory of the source this repository publishes: tests, fixtures and test support excluded. */
function sourceFiles(directory: string): string[] {
  return readdirSync(directory, { recursive: true, encoding: 'utf8' })
    .filter((path) => path.endsWith('.ts') && !path.endsWith('.d.ts'))
    .filter((path) => !/(^|\/)(test|tests|__tests__|__fixtures__|testing)\//u.test(path))
    .filter((path) => !/\.(test|test-support|integration|workerd-suite)\.ts$|fixture/u.test(path))
    .map((path) => join(directory, path));
}

/**
 * Every exported storage class in Weft and the storage packages whose `capabilities()` can report
 * `conditionalBatch`: the class declares the capability with a value other than `false`, or
 * extends a class that does. A class another one extends is a base, and its subclasses are listed
 * instead; a wrapper that forwards its inner store's capabilities declares no value of its own.
 */
function conditionalBatchAdapters(): string[] {
  const packagesDirectory = join(packageDirectory, '..');
  const directories = [
    join(packageDirectory, 'src'),
    ...readdirSync(packagesDirectory)
      .filter((name) => name === 'storage' || name.startsWith('storage-'))
      .map((name) => join(packagesDirectory, name, 'src')),
  ];
  const declaring = new Set<string>();
  const parents = new Map<string, string>();
  for (const file of directories.flatMap(sourceFiles)) {
    const source = readFileSync(file, 'utf8');
    const declarations = [...source.matchAll(/^export class (\w+)(?: extends (\w+))?/gmu)];
    declarations.forEach((declaration, index) => {
      const [, name, parent] = declaration;
      if (name === undefined) return;
      if (parent !== undefined) parents.set(name, parent);
      const body = source.slice(declaration.index, declarations[index + 1]?.index ?? source.length);
      if (/^\s*conditionalBatch: (?!false\b)/mu.test(body)) declaring.add(name);
    });
  }
  const reports = (name: string): boolean => {
    const parent = parents.get(name);
    return declaring.has(name) || (parent !== undefined && reports(parent));
  };
  const candidates = [...new Set([...declaring, ...parents.keys()])].filter(reports);
  const bases = new Set(candidates.flatMap((name) => parents.get(name) ?? []));
  return candidates.filter((name) => !bases.has(name));
}
