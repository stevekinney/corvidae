import { afterAll, beforeAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { hostedInterfacePaths, identicalMoves } from './identical-moves.ts';
import { defaultRunner } from './process-runner.ts';

const directory = mkdtempSync(join(tmpdir(), 'chef-identical-moves-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

function git(...args: string[]): string {
  const result = defaultRunner(['git', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], {
    cwd: directory,
  });
  if (result.code !== 0) throw new Error(`git ${args.join(' ')}: ${result.stderr}`);
  return result.stdout.trim();
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(directory, path)), { recursive: true });
  writeFileSync(join(directory, path), text);
}

// Content long enough that a one-byte edit leaves the file highly similar, so only the 100% rule
// can tell the edited rename from the exact one.
const body = (name: string) =>
  Array.from({ length: 40 }, (_, line) => `${name} ${line}`).join('\n');

const before = {
  'components/old/src/moved.ts': body('moved'),
  'components/old/src/edited.ts': body('edited'),
  'components/old/src/kept.ts': body('kept'),
  'components/old/src/removed.ts': body('removed'),
};
let base = '';
let head = '';

beforeAll(() => {
  git('init', '-q', '-b', 'main');
  for (const [path, text] of Object.entries(before)) write(path, text);
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  base = git('rev-parse', 'HEAD');
  mkdirSync(join(directory, 'components/new/src'), { recursive: true });
  git('mv', 'components/old/src/moved.ts', 'components/new/src/moved.ts');
  git('mv', 'components/old/src/edited.ts', 'components/new/src/edited.ts');
  write('components/new/src/edited.ts', `${body('edited')}!`);
  // An exact copy of a file that still exists is new interface, not a move.
  write('components/new/src/copy-of-kept.ts', body('kept'));
  git('rm', '-q', 'components/old/src/removed.ts');
  git('add', '-A');
  git('commit', '-q', '-m', 'head');
  head = git('rev-parse', 'HEAD');
});

test('both sides of an exact rename are moves; every other change is not', () => {
  const moves = identicalMoves(defaultRunner, directory, base, head);
  expect(moves).toEqual(new Set(['components/old/src/moved.ts', 'components/new/src/moved.ts']));
});

test('three dots read the same diff from the merge base', () => {
  git('switch', '-q', '-c', 'side', base);
  write('unrelated.txt', 'main moved on');
  git('add', '-A');
  git('commit', '-q', '-m', 'main moved on');
  const tip = git('rev-parse', 'HEAD');
  expect(identicalMoves(defaultRunner, directory, tip, head, true)).toEqual(
    identicalMoves(defaultRunner, directory, base, head),
  );
  git('switch', '-q', 'main');
});

test('a rename limit does not hide an exact rename', () => {
  const limited = defaultRunner(
    [
      'git',
      '-c',
      'diff.renameLimit=1',
      'diff',
      '--name-status',
      '-z',
      '--find-renames=100%',
      '-l0',
      '--diff-filter=R',
      base,
      head,
    ],
    { cwd: directory },
  );
  expect(limited.stdout).toContain(
    'R100\0components/old/src/moved.ts\0components/new/src/moved.ts',
  );
});

test('the hosted scope lists the changed interface paths without the move', () => {
  expect(hostedInterfacePaths(defaultRunner, directory, base, head)).toEqual([
    'components/new/src/copy-of-kept.ts',
    'components/new/src/edited.ts',
    'components/old/src/edited.ts',
    'components/old/src/removed.ts',
  ]);
});

test('the command line writes that list as JSON to the named file', () => {
  const output = join(directory, 'scope.json');
  const result = defaultRunner(
    [
      'bun',
      join(import.meta.dir, 'identical-moves.ts'),
      'hosted-scope',
      '--base',
      base,
      '--head',
      head,
      '--output',
      output,
    ],
    { cwd: directory },
  );
  expect(result.code).toBe(0);
  expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual(
    hostedInterfacePaths(defaultRunner, directory, base, head),
  );
});

test('a failing git is a problem, never an empty set', () => {
  expect(identicalMoves(defaultRunner, directory, 'nonexistent', head)).toContain(
    'could not be read',
  );
});
