import { afterEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Runner, RunnerResult } from '../chef/process-runner.ts';
import { claudeCreate, claudeRemove, LifecycleRefusal } from './lifecycle.ts';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** A main checkout in a temporary directory and a runner that records and answers commands. */
function world(answer: (command: string[]) => RunnerResult | undefined = () => undefined) {
  const checkout = realpathSync(mkdtempSync(join(tmpdir(), 'worktree-lifecycle-')));
  roots.push(checkout);
  const calls: string[][] = [];
  const runner: Runner = (command) => {
    calls.push([...command]);
    const answered = answer(command);
    if (answered !== undefined) return answered;
    if (command[0] === 'git' && command.includes('--git-common-dir'))
      return { code: 0, stdout: `${join(checkout, '.git')}\n`, stderr: '' };
    return { code: 0, stdout: '', stderr: '' };
  };
  const out: string[] = [];
  const err: string[] = [];
  const streams = {
    stdout: { write: (text: string) => out.push(text) },
    stderr: { write: (text: string) => err.push(text) },
  };
  return { checkout, calls, runner, streams, out, err };
}

const input = (fields: Record<string, unknown>) => JSON.stringify(fields);

describe('claudeCreate', () => {
  test('creates through wt without its hooks, from a fetched origin/main, and prints only the path', () => {
    const { checkout, calls, runner, streams, out } = world();
    expect(claudeCreate(input({ name: 'agent-a1', cwd: checkout }), streams, runner)).toBe(0);
    const path = join(checkout, '.claude', 'worktrees', 'agent-a1');
    expect(out).toEqual([`${path}\n`]);
    const fetch = calls.findIndex((command) => command[0] === 'git' && command[1] === 'fetch');
    const create = calls.findIndex((command) => command[0] === 'wt');
    expect(fetch).toBeGreaterThanOrEqual(0);
    expect(create).toBeGreaterThan(fetch);
    expect(calls[create]).toEqual(
      expect.arrayContaining([
        '--create',
        'worktree-agent-a1',
        '--base',
        'origin/main',
        '--path',
        path,
        '--no-hooks',
      ]),
    );
    // Approval of project hooks is the owner's, so automation never passes --yes.
    expect(calls[create]).not.toContain('--yes');
    expect(calls.some((command) => command[1]?.endsWith('bootstrap.ts') === true)).toBe(true);
  });

  test('a failed bootstrap still returns the path, so isolated subagents keep working', () => {
    const { checkout, runner, streams, out, err } = world((command) =>
      command[1]?.endsWith('bootstrap.ts') === true
        ? { code: 1, stdout: '', stderr: 'install failed' }
        : undefined,
    );
    expect(claudeCreate(input({ name: 'agent-b2', cwd: checkout }), streams, runner)).toBe(0);
    expect(out).toHaveLength(1);
    expect(err.join('')).toContain('install failed');
  });

  test('falls back to git worktree add when wt is not installed', () => {
    const { checkout, calls, runner, streams, err } = world((command) =>
      command[0] === 'wt' ? { code: 127, stdout: '', stderr: 'wt: not found' } : undefined,
    );
    claudeCreate(input({ name: 'agent-c3', cwd: checkout }), streams, runner);
    expect(
      calls.some(
        (command) => command[0] === 'git' && command[1] === 'worktree' && command[2] === 'add',
      ),
    ).toBe(true);
    expect(err.join('')).toContain('wt is not installed');
  });

  test('a wt failure other than a missing program is not papered over with git', () => {
    const { checkout, calls, runner, streams } = world((command) =>
      command[0] === 'wt' ? { code: 1, stdout: '', stderr: 'branch exists' } : undefined,
    );
    expect(() => claudeCreate(input({ name: 'agent-d4', cwd: checkout }), streams, runner)).toThrow(
      'branch exists',
    );
    expect(calls.some((command) => command[1] === 'worktree')).toBe(false);
  });

  test('refuses a name that would leave the worktrees directory', () => {
    const { checkout, calls, runner, streams } = world();
    expect(() =>
      claudeCreate(input({ name: '../escape', cwd: checkout }), streams, runner),
    ).toThrow(LifecycleRefusal);
    expect(calls.some((command) => command[0] === 'wt')).toBe(false);
  });
});

describe('claudeRemove', () => {
  test('stops the development host before removing, and a refused stop removes nothing', () => {
    const { checkout, calls, runner, streams } = world((command) =>
      command[2] === 'stop' ? { code: 1, stdout: '', stderr: 'a host answers' } : undefined,
    );
    const path = join(checkout, '.claude', 'worktrees', 'agent-e5');
    mkdirSync(path, { recursive: true });
    expect(() => claudeRemove(input({ worktree_path: path }), streams, runner)).toThrow(
      'a host answers',
    );
    expect(calls.some((command) => command[0] === 'wt')).toBe(false);
  });

  test('removes with wt after the stop, letting wt delete only a merged branch', () => {
    const { checkout, calls, runner, streams } = world();
    const path = join(checkout, '.claude', 'worktrees', 'agent-f6');
    mkdirSync(path, { recursive: true });
    expect(claudeRemove(input({ worktree_path: path }), streams, runner)).toBe(0);
    const stop = calls.findIndex((command) => command[2] === 'stop');
    const remove = calls.findIndex((command) => command[0] === 'wt');
    expect(remove).toBeGreaterThan(stop);
    expect(calls[remove]).not.toContain('--force');
    expect(calls[remove]).not.toContain('--force-delete');
  });

  test('a worktree that is already gone is done', () => {
    const { checkout, calls, runner, streams } = world();
    expect(claudeRemove(input({ worktree_path: join(checkout, 'gone') }), streams, runner)).toBe(0);
    expect(calls).toEqual([]);
  });
});
