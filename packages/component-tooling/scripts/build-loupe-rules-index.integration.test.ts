/**
 * Runs the documented command that rebuilds the pinned Loupe rule index, against a small fixture
 * of a Loupe plugin, and reads the index it writes. The child runs at module scope, where no
 * per-test clock applies, and the tests assert on what it recorded.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, test } from 'bun:test';

import { runWithHangGuard } from '@lostgradient/testing/hang-guard';

import { BUILD_LOUPE_RULES_INDEX_COMMAND } from './build-loupe-rules-index.ts';

const directories: string[] = [];
afterAll(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

function fixtureLoupe(rules: unknown, version = '9.9.9'): string {
  const root = mkdtempSync(join(tmpdir(), 'loupe-fixture-'));
  directories.push(root);
  mkdirSync(join(root, 'skills/ui-rules'), { recursive: true });
  writeFileSync(join(root, 'skills/ui-rules/rules.index.json'), JSON.stringify(rules));
  writeFileSync(join(root, 'plugin.json'), JSON.stringify({ name: 'loupe', version }));
  return root;
}

async function runCommand(
  ...args: string[]
): Promise<{ exitCode: number | null; stderr: string; stdout: string }> {
  const [script] = BUILD_LOUPE_RULES_INDEX_COMMAND.split(' ').slice(1);
  const result = await runWithHangGuard([
    'bun',
    join(import.meta.dir, '..', '..', '..', script!),
    ...args,
  ]);
  return {
    exitCode: result.exitCode,
    stderr: result.stderr.toString(),
    stdout: result.stdout.toString(),
  };
}

const loupe = fixtureLoupe([
  { id: 'UI-010', title: 'Second', category: 'forms', tier: 'critical', card: 'cards/a.md' },
  { id: 'UI-002', title: 'First', category: 'layout', tier: 'major', card: 'cards/b.md' },
]);
const output = join(loupe, 'out.json');
const built = await runCommand(loupe, '--output', output);

const withoutIdentifier = await runCommand(
  fixtureLoupe([{ title: 'x', category: 'x', tier: 'x' }]),
  '--output',
  join(tmpdir(), 'never-written.json'),
);

const duplicated = fixtureLoupe([
  { id: 'UI-001', title: 'x', category: 'x', tier: 'x' },
  { id: 'UI-001', title: 'y', category: 'x', tier: 'x' },
]);
const twice = await runCommand(duplicated, '--output', join(duplicated, 'out.json'));

const withoutPath = await runCommand();

describe('the documented command that rebuilds the pinned Loupe rule index', () => {
  test('writes the version and each rule of a fixture Loupe, sorted, without its card paths', () => {
    expect(built.stderr).toBe('');
    expect(built.exitCode).toBe(0);
    expect(JSON.parse(readFileSync(output, 'utf8'))).toEqual({
      loupeVersion: '9.9.9',
      rules: [
        { id: 'UI-002', title: 'First', category: 'layout', tier: 'major' },
        { id: 'UI-010', title: 'Second', category: 'forms', tier: 'critical' },
      ],
    });
  });

  test('fails, naming the problem, on a rule with no ID and on a duplicated one', () => {
    expect(withoutIdentifier.exitCode).toBe(1);
    expect(withoutIdentifier.stderr).toContain('not UI-NNN');
    expect(twice.exitCode).toBe(1);
    expect(twice.stderr).toContain('UI-001 is listed twice');
  });

  test('prints its usage when it is given no path', () => {
    expect(withoutPath.exitCode).toBe(2);
    expect(withoutPath.stderr).toContain('Usage');
  });
});
