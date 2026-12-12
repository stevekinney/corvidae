import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';
import { registeredFencingPairs } from './multi-engine-fencing.test-support.ts';

/**
 * The operating contract advertises multi-engine use only for a storage adapter and ownership
 * mode the multi-engine fencing fixture runs (COR-3053). Neither list is copied here: the
 * advertised rows come from the contract's table and the proven pairs from the fixture's registry.
 */

const packageDirectory = join(import.meta.dir, '../..');
const contractPath = join(packageDirectory, 'documentation/reference/operating-contract.md');
const fixtureFile = 'multi-engine-fencing.integration.test.ts';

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

  test('cites the fixture for every advertised row and only for those', () => {
    for (const row of rows) {
      const advertised = row.use.startsWith('Advertised');
      expect({ row: pairOf(row), cites: row.evidence.includes(fixtureFile) }).toEqual({
        row: pairOf(row),
        cites: advertised,
      });
      if (!advertised) expect(row.use).toStartWith('Not advertised');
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
});
