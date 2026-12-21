import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  generateComponentMetadataInWorkers,
  orderMetadataResults,
  partitionComponents,
  readWorkerResult,
} from './generate-component-metadata-parallel.ts';

test('empty input produces no results', async () => {
  expect(await generateComponentMetadataInWorkers([])).toEqual([]);
});

test('partitions components into two disjoint ordered batches', () => {
  expect(partitionComponents([])).toEqual([]);
  expect(partitionComponents(['a'])).toEqual([['a']]);
  expect(partitionComponents(['a', 'b'])).toEqual([['a'], ['b']]);
  const components = ['a', 'b', 'c', 'd', 'e'];
  expect(partitionComponents(components)).toEqual([
    ['a', 'c', 'e'],
    ['b', 'd'],
  ]);
});

test('returns results in source order and refuses missing or duplicate components', () => {
  const expected = ['a', 'b'];
  const a = { name: 'a', schema: {}, variables: [] };
  const b = { name: 'b', schema: {}, variables: [] };
  expect(orderMetadataResults(expected, [b, a])).toEqual([a, b]);
  expect(() => orderMetadataResults(expected, [a, a])).toThrow();
  expect(() => orderMetadataResults(expected, [a])).toThrow();
  expect(() => orderMetadataResults(expected, [a, { ...b, name: 'c' }])).toThrow();
});

test('a malformed result file names the worker, its size and its tail', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'metadata-result-'));
  try {
    const path = join(directory, 'worker-1.json');
    const body = `[{"name":"a","schema":{${'x'.repeat(300)}`;
    writeFileSync(path, body);
    const error = await readWorkerResult(path, 1).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(Error);
    const { message } = error as Error;
    expect(message).toContain('worker 1');
    expect(message).toContain(`${body.length} bytes`);
    expect(message).toContain(JSON.stringify(body.slice(-200)).slice(1, -1));
    expect(message).not.toContain('x'.repeat(201));
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
