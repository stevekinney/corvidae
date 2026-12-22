import { expect, test } from 'bun:test';

import {
  coverageDirectory,
  coverageFileName,
  createCallTable,
  lcovOf,
  lineHitsOf,
  mergeLineHits,
  type LineHits,
} from './coverage.ts';

const workingDirectory = '/repository/workspace';

test('names the file after the host file, with the separators replaced', () => {
  expect(coverageFileName('/repository/workspace/src/a/b.test.ts', workingDirectory)).toMatch(
    /^[0-9a-f]{8}__src__a__b\.test\.ts\.lcov\.info$/,
  );
});

test('two workspaces with a host file at one relative path get two names', () => {
  const first = coverageFileName('/repository/one/src/x.test.ts', '/repository/one');
  const second = coverageFileName('/repository/two/src/x.test.ts', '/repository/two');
  expect(first).not.toBe(second);
  expect(coverageFileName('/repository/one/src/x.test.ts', '/repository/one')).toBe(first);
});

test('an answered call leaves the table', () => {
  const calls = createCallTable();
  const answers: unknown[] = [];
  const first = calls.add((message) => answers.push(message.result));
  const second = calls.add((message) => answers.push(message.result));
  expect(calls.size).toBe(2);
  calls.settle({ id: first, result: 'a' });
  calls.settle({ id: first, result: 'again' });
  calls.settle({ result: 'event' });
  expect(calls.size).toBe(1);
  calls.settle({ id: second, result: 'b' });
  expect(calls.size).toBe(0);
  expect(answers).toEqual(['a', 'b']);
});

test('merging line hits sums the counts of a shared line and keeps the rest', () => {
  const merged = mergeLineHits(
    new Map([['a.ts', new Map([[1, 2]])]]),
    new Map([
      [
        'a.ts',
        new Map([
          [1, 3],
          [2, 0],
        ]),
      ],
      ['b.ts', new Map([[5, 1]])],
    ]),
  );
  expect(merged).toEqual(
    new Map([
      [
        'a.ts',
        new Map([
          [1, 5],
          [2, 0],
        ]),
      ],
      ['b.ts', new Map([[5, 1]])],
    ]),
  );
});

test('resolves the directory against the working directory', () => {
  expect(coverageDirectory('/absolute/place', workingDirectory)).toBe('/absolute/place');
  expect(coverageDirectory('relative/place', workingDirectory)).toBe(
    '/repository/workspace/relative/place',
  );
  expect(coverageDirectory(undefined, workingDirectory)).toBeUndefined();
  expect(coverageDirectory('', workingDirectory)).toBeUndefined();
});

test('leaves out dependencies, runner modules and modules that are not files', () => {
  const lines = new Map([[1, 1]]);
  const hits: LineHits = new Map([
    ['src/own.ts', lines],
    ['../../node_modules/dependency/index.js', lines],
    ['/repository/workspace/in-isolate/standin.ts', lines],
    ['/repository/workspace/in-isolate', lines],
    ['node:assert', lines],
    ['workerd-testing:runner-entry', lines],
  ]);
  const lcov = lcovOf(hits, workingDirectory, ['/repository/workspace/in-isolate']);
  expect(lcov).toBe('TN:\nSF:src/own.ts\nDA:1,1\nLF:1\nLH:1\nend_of_record\n');
});

test('omits unnamed sources while preserving mapping deltas for the following named source', () => {
  const bundle = 'xy';
  const hits = lineHitsOf(
    bundle,
    {
      sources: ['unused.ts', null, 'src/named.ts'],
      // The unnamed segment advances source and original line; the named segment advances both again.
      mappings: 'ACCA,CCCA',
    },
    [
      {
        scriptId: 'bundle',
        url: 'bundle.js',
        functions: [
          { functionName: '', ranges: [{ startOffset: 0, endOffset: bundle.length, count: 7 }] },
        ],
      },
    ],
  );
  expect(hits).toEqual(new Map([['src/named.ts', new Map([[3, 7]])]]));
});
