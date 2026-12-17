import { afterEach, expect, spyOn, test } from 'bun:test';
import * as fileSystem from 'node:fs';
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  CINDER_GENERATED_OUTPUTS,
  CINDER_PACKAGE_NAME,
  TOKENS_GENERATED_OUTPUTS,
  TOKENS_PACKAGE_NAME,
  cinderGeneratedStaleness,
  findCinderDirectory,
} from './ensure-cinder-generated.ts';

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function fixture(): { cinder: string; tokens: string } {
  const root = mkdtempSync(join(tmpdir(), 'corvidae-ensure-cinder-'));
  directories.push(root);
  const cinder = join(root, 'components/core');
  const tokens = join(root, 'components/tokens');
  const touch = (path: string, seconds: number) => {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
    utimesSync(path, seconds, seconds);
  };
  touch(join(tokens, 'src/tokens/sets/colors.tokens.json'), 1_000);
  touch(join(cinder, 'src/index.ts'), 1_000);
  mkdirSync(join(tokens, 'scripts'), { recursive: true });
  mkdirSync(join(cinder, 'scripts'), { recursive: true });
  writeFileSync(join(tokens, 'package.json'), JSON.stringify({ name: TOKENS_PACKAGE_NAME }));
  utimesSync(join(tokens, 'package.json'), 1_000, 1_000);
  touch(join(root, 'packages/component-tooling/scripts/generate.ts'), 1_000);
  touch(join(root, 'packages/component-tooling/src/schema.ts'), 1_000);
  writeFileSync(join(root, 'package.json'), JSON.stringify({ workspaces: ['components/*'] }));
  utimesSync(join(root, 'package.json'), 1_000, 1_000);
  touch(join(root, 'bun.lock'), 1_000);
  touch(join(root, 'packages/component-tooling/package.json'), 1_000);
  touch(join(cinder, 'package.json'), 1_000);
  for (const output of CINDER_GENERATED_OUTPUTS) touch(join(cinder, output), 2_000);
  for (const output of TOKENS_GENERATED_OUTPUTS) touch(join(tokens, output), 2_000);
  return { cinder, tokens };
}

test('changed metadata tooling and root package inputs invalidate Cinder outputs', () => {
  for (const relative of [
    'packages/component-tooling/scripts/generate.ts',
    'packages/component-tooling/src/schema.ts',
    'packages/component-tooling/package.json',
    'components/core/package.json',
    'components/tokens/package.json',
    'package.json',
    'bun.lock',
  ]) {
    const { cinder } = fixture();
    const root = join(cinder, '..', '..');
    utimesSync(join(root, relative), 3_000, 3_000);
    expect(cinderGeneratedStaleness(cinder)).toBe('an input is newer than the oldest output');
  }
});

test('a changed README or interface guide invalidates the guidance Cinder generates from them', () => {
  for (const relative of ['README.md', 'documentation/interface-guide.md']) {
    const { cinder } = fixture();
    const path = join(cinder, relative);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, '');
    utimesSync(path, 1_000, 1_000);
    expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
    utimesSync(path, 3_000, 3_000);
    expect(cinderGeneratedStaleness(cinder)).toBe('an input is newer than the oldest output');
  }
});

test('a changed foundation partial invalidates the token readers Cinder generates from it', () => {
  const { cinder } = fixture();
  const partial = join(cinder, '..', 'foundation/src/styles/components/_input-frame.css');
  mkdirSync(dirname(partial), { recursive: true });
  writeFileSync(partial, '');
  utimesSync(partial, 1_000, 1_000);
  expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
  utimesSync(partial, 3_000, 3_000);
  expect(cinderGeneratedStaleness(cinder)).toBe('an input is newer than the oldest output');
});

test('a changed settled-decisions ledger invalidates the decisions Cinder generates from it', () => {
  const { cinder } = fixture();
  const ledger = join(cinder, '..', 'ui.decisions.json');
  writeFileSync(ledger, '');
  utimesSync(ledger, 1_000, 1_000);
  expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
  utimesSync(ledger, 3_000, 3_000);
  expect(cinderGeneratedStaleness(cinder)).toBe('an input is newer than the oldest output');
});

test('reports a missing output and leaves fresh output current', () => {
  const { cinder, tokens } = fixture();
  expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
  rmSync(join(tokens, 'src/tokens/resolved/dark.json'));
  expect(cinderGeneratedStaleness(cinder)).toContain('resolved/dark.json is missing');
});

test('an input newer than the oldest output is stale, and a test file is not an input', () => {
  const { cinder, tokens } = fixture();
  const input = join(tokens, 'src/tokens/sets/colors.tokens.json');
  utimesSync(input, 3_000, 3_000);
  expect(cinderGeneratedStaleness(cinder)).toBe('an input is newer than the oldest output');
  const test = join(tokens, 'src/tokens/sets/colors.test.ts');
  writeFileSync(test, '');
  utimesSync(input, 1_000, 1_000);
  utimesSync(test, 3_000, 3_000);
  expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
});

test('a temporary input removed after listing does not abort the freshness check', () => {
  const { cinder } = fixture();
  const temporary = join(cinder, 'src/.forbidden-style-fixture.svelte');
  writeFileSync(temporary, '<style>p { color: red; }</style>');
  const stat = fileSystem.statSync;
  const read = spyOn(fileSystem, 'statSync').mockImplementation(((...args) => {
    if (args[0] === temporary) rmSync(temporary);
    return stat(...args);
  }) as typeof stat);
  try {
    expect(cinderGeneratedStaleness(cinder)).toBeUndefined();
    expect(read.mock.calls.some(([path]) => path === temporary)).toBe(true);
  } finally {
    read.mockRestore();
  }
});

test('finds the workspace named @lostgradient/cinder wherever it lives, skipping every other manifest', () => {
  const root = mkdtempSync(join(tmpdir(), 'corvidae-find-cinder-'));
  directories.push(root);
  const manifest = (directory: string, contents: string) => {
    mkdirSync(join(root, directory), { recursive: true });
    writeFileSync(join(root, directory, 'package.json'), contents);
  };
  manifest('.', JSON.stringify({ workspaces: ['applications/*', 'components/*'] }));
  manifest('applications/shell', JSON.stringify({ name: '@lostgradient/shell' }));
  manifest('components/broken', '{');
  manifest('components/unnamed', JSON.stringify({ private: true }));
  // A workspace the root does not list is not searched.
  manifest('libraries/cinder-copy', JSON.stringify({ name: CINDER_PACKAGE_NAME }));
  mkdirSync(join(root, 'components/no-manifest'), { recursive: true });
  expect(() => findCinderDirectory(root)).toThrow(CINDER_PACKAGE_NAME);
  manifest('components/design-system', JSON.stringify({ name: CINDER_PACKAGE_NAME }));
  expect(findCinderDirectory(root)).toBe(join(root, 'components/design-system'));
  manifest('.', '{');
  expect(() => findCinderDirectory(root)).toThrow(CINDER_PACKAGE_NAME);
});
