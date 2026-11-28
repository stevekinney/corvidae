import { describe, expect, test } from 'bun:test';
import { candidatePreflight } from './candidate-preflight.ts';
import type { Runner } from './process-runner.ts';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const mergeBase = 'c'.repeat(40);
const root = process.cwd();

function setup(
  options: { fail?: string; drift?: boolean; dirty?: boolean; changed?: string } = {},
) {
  const commands: string[][] = [];
  let reads = 0;
  const runner: Runner = (command) => {
    commands.push(command);
    const joined = command.join(' ');
    if (options.fail && joined.includes(options.fail))
      return { code: 1, stdout: '', stderr: 'failed' };
    if (joined === 'git rev-parse HEAD') return { code: 0, stdout: head, stderr: '' };
    if (command[1] === 'merge-base') return { code: 0, stdout: mergeBase, stderr: '' };
    if (joined === 'git status --porcelain')
      return { code: 0, stdout: options.dirty ? ' M a' : '', stderr: '' };
    if (command[0] === 'gh')
      return {
        code: 0,
        stdout: JSON.stringify({ object: { sha: options.drift && reads++ > 0 ? base : head } }),
        stderr: '',
      };
    if (command[1] === 'diff')
      return {
        code: 0,
        stdout: options.changed ?? 'applications/interborough/tests/e2e/30-tasks.spec.ts',
        stderr: '',
      };
    return { code: 0, stdout: '', stderr: '' };
  };
  return {
    commands,
    run: () =>
      candidatePreflight({
        root,
        base,
        head,
        branch: 'chef/test',
        repository: 'owner/repository',
        runner,
      }),
  };
}

describe('candidate preflight', () => {
  test('runs changed workspace lint and types against the exact clean published candidate', () => {
    const { commands, run } = setup();
    run();
    expect(
      commands.some(
        (command) =>
          command.includes('lint') &&
          command.includes('typecheck') &&
          command.includes('--filter=...@lostgradient/interborough'),
      ),
    ).toBe(true);
    expect(commands.filter((command) => command[0] === 'gh')).toHaveLength(2);
    expect(commands.some((command) => command.includes('--frozen-lockfile'))).toBe(true);
    expect(commands).toContainEqual([
      'git',
      'diff',
      '--name-only',
      '--no-renames',
      mergeBase,
      head,
    ]);
    expect(commands.some((command) => command.includes('lint:root'))).toBe(false);
  });
  test('root script changes include root lint and types', () => {
    const { commands, run } = setup({ changed: 'scripts/chef/delivery-request.ts' });
    run();
    expect(commands.some((command) => command.includes('lint:root'))).toBe(true);
    expect(commands.some((command) => command.includes('typecheck:root'))).toBe(true);
  });
  test('refuses a dirty or moved candidate and a failing check', () => {
    for (const options of [{ dirty: true }, { drift: true }, { fail: 'turbo run lint' }])
      expect(setup(options).run).toThrow();
  });
});
