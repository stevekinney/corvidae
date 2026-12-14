import { afterAll, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { runWithHangGuard } from '../../testing/testing/src/hang-guard.ts';
import { rootScriptEnvironment } from '../environment-configuration.ts';

// The real git is the behavior: every process runs at module scope and the tests assert on the
// recorded results.
const directory = mkdtempSync(join(tmpdir(), 'chef-identical-moves-'));
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const environment = {
  ...rootScriptEnvironment(),
  GIT_AUTHOR_NAME: 'fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_NAME: 'fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
};

async function git(...args: string[]): Promise<string> {
  const result = await runWithHangGuard(['git', ...args], { cwd: directory, env: environment });
  if (!result.success) throw new Error(`git ${args.join(' ')}: ${result.stderr.toString()}`);
  return result.stdout.toString().trim();
}

function write(path: string, text: string): void {
  mkdirSync(dirname(join(directory, path)), { recursive: true });
  writeFileSync(join(directory, path), text);
}

// Content long enough that a one-byte edit leaves the file highly similar, so only the 100% rule
// can tell the edited rename from the exact one.
const body = (name: string) =>
  Array.from({ length: 40 }, (_, line) => `${name} ${line}`).join('\n');

await git('init', '-q', '-b', 'main');
for (const name of ['moved', 'edited', 'kept', 'removed'])
  write(`components/old/src/${name}.ts`, body(name));
await git('add', '-A');
await git('commit', '-q', '-m', 'base');
const base = await git('rev-parse', 'HEAD');

mkdirSync(join(directory, 'components/new/src'), { recursive: true });
await git('mv', 'components/old/src/moved.ts', 'components/new/src/moved.ts');
await git('mv', 'components/old/src/edited.ts', 'components/new/src/edited.ts');
write('components/new/src/edited.ts', `${body('edited')}!`);
// An exact copy of a file that still exists is new interface, not a move.
write('components/new/src/copy-of-kept.ts', body('kept'));
await git('rm', '-q', 'components/old/src/removed.ts');
await git('add', '-A');
await git('commit', '-q', '-m', 'head');
const head = await git('rev-parse', 'HEAD');

// The branch moves on after the merge base; three dots must read from the merge base.
await git('switch', '-q', '-c', 'side', base);
write('unrelated.txt', 'main moved on');
await git('add', '-A');
await git('commit', '-q', '-m', 'main moved on');
const tip = await git('rev-parse', 'HEAD');
await git('switch', '-q', 'main');

const command = join(import.meta.dir, 'identical-moves-command.ts');
async function run(name: string, ...args: string[]) {
  const output = join(directory, `${name}.json`);
  const result = await runWithHangGuard(['bun', command, name, '--output', output, ...args], {
    cwd: directory,
    env: environment,
  });
  return {
    result,
    paths: result.success ? (JSON.parse(readFileSync(output, 'utf8')) as string[]) : undefined,
  };
}

const exact = await run('moves', '--base', base, '--head', head);
const threeDot = await run('moves', '--base', tip, '--head', head, '--three-dot');
const hosted = await run('hosted-scope', '--base', base, '--head', head);
const unknown = await run('moves', '--base', 'nonexistent', '--head', head);
const limited = await runWithHangGuard(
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
  { cwd: directory, env: environment },
);

test('both sides of an exact rename are moves; an edited rename, a copy and a delete are not', () => {
  expect(exact.paths).toEqual(['components/new/src/moved.ts', 'components/old/src/moved.ts']);
});

test('three dots read the same diff from the merge base', () => {
  expect(threeDot.paths).toEqual(exact.paths);
});

test('a rename limit does not hide an exact rename', () => {
  expect(limited.stdout.toString()).toContain(
    'R100\0components/old/src/moved.ts\0components/new/src/moved.ts',
  );
});

test('the hosted scope keeps every changed interface path except the moved one', () => {
  expect(hosted.paths).toEqual([
    'components/new/src/copy-of-kept.ts',
    'components/new/src/edited.ts',
    'components/old/src/edited.ts',
    'components/old/src/removed.ts',
  ]);
});

test('a failing git is a failure, never an empty list', () => {
  expect(unknown.result.success).toBe(false);
  expect(unknown.result.stderr.toString()).toContain('could not be read');
});
