/// <reference lib="dom" />
import { describe, expect, test } from 'bun:test';

import {
  fakeDataTransfer,
  UNREADABLE,
  type FakeFolder,
} from '@lostgradient/testing/dropped-entries';
import { captureDroppedSources, walkDroppedSources, type ReadResult } from './dropped-entries.ts';

const file = (name: string) => new File(['x'], name);

async function read(
  dataTransfer: DataTransfer,
  proceed: (results: ReadResult[]) => boolean = () => true,
): Promise<ReadResult[]> {
  const results: ReadResult[] = [];
  await walkDroppedSources(captureDroppedSources(dataTransfer), (result) => {
    results.push(result);
    return proceed(results);
  });
  return results;
}

const paths = (results: ReadResult[]) => results.map((result) => result.path);

describe('walkDroppedSources', () => {
  test('gives a loose file its name and a folder file its path', async () => {
    const results = await read(
      fakeDataTransfer({
        'notes.md': file('notes.md'),
        skill: { 'run.ts': file('run.ts'), docs: { deep: { 'a.md': file('a.md') } } },
      }),
    );
    expect(paths(results)).toEqual(['notes.md', 'skill/run.ts', 'skill/docs/deep/a.md']);
  });

  test('reads every batch of a folder that answers 100 entries at a time', async () => {
    const folder: FakeFolder = Object.fromEntries(
      Array.from({ length: 250 }, (_, index) => [`${index}.md`, file(`${index}.md`)]),
    );
    const results = await read(fakeDataTransfer({ many: folder }, { batchSize: 100 }));
    expect(results).toHaveLength(250);
    expect(new Set(paths(results)).size).toBe(250);
  });

  test('names a file that fails to read, and reads the rest', async () => {
    const results = await read(
      fakeDataTransfer({ skill: { a: file('a'), b: UNREADABLE, c: file('c') } }),
    );
    expect(results.map((result) => [result.path, result.file?.name])).toEqual([
      ['skill/a', 'a'],
      ['skill/b', undefined],
      ['skill/c', 'c'],
    ]);
  });

  test('reads nothing more once told to stop', async () => {
    const reads: string[] = [];
    await read(
      fakeDataTransfer(
        { skill: { a: file('a'), b: file('b'), c: file('c') }, other: {} },
        { batchSize: 2, onRead: (path) => reads.push(path) },
      ),
      (results) => results.length < 2,
    );
    expect(reads).toEqual(['skill/', 'skill/a', 'skill/b']);
  });

  test('falls back to the files of a drop that lists no items', () => {
    const dataTransfer = { files: [file('a.md')] } as unknown as DataTransfer;
    expect(captureDroppedSources(dataTransfer).map((source) => source.path)).toEqual(['a.md']);
  });
});
