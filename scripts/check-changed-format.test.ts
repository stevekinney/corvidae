import { expect, test } from 'bun:test';

import { formatCommand } from './check-changed-format.ts';

test('passes existing changed paths literally and skips deleted paths', () => {
  expect(
    formatCommand(['with spaces.ts', '-option.md', 'old.ts'], (path) => path !== 'old.ts'),
  ).toEqual([
    'bunx',
    'prettier',
    '--check',
    '--ignore-unknown',
    './with spaces.ts',
    './-option.md',
  ]);
});

test.each([
  '.prettierignore',
  '.gitignore',
  '.editorconfig',
  'packages/one/.prettierrc.json',
  'packages/one/prettier.config.mjs',
  'packages/one/package.json',
  'bun.lock',
])('checks the whole tree when a formatter input changes or is removed: %s', (path) => {
  expect(formatCommand([path], () => false)).toEqual(['bun', 'run', 'format:check']);
});

test('does not invoke Prettier when no changed files remain', () => {
  expect(formatCommand(['removed.ts'], () => false)).toBeUndefined();
});
