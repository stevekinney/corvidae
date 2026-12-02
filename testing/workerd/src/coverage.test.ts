import { expect, test } from 'bun:test';

import { coverageDirectory, coverageFileName, lcovOf, type LineHits } from './coverage.ts';

const workingDirectory = '/repository/workspace';

test('names the file after the host file, with the separators replaced', () => {
  expect(coverageFileName('/repository/workspace/src/a/b.test.ts', workingDirectory)).toBe(
    'src__a__b.test.ts.lcov.info',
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
