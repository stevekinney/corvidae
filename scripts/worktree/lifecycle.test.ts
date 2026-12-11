import { describe, expect, test } from 'bun:test';
import { join } from 'node:path';
import type { Runner, RunnerResult } from '../chef/process-runner.ts';
import { createCheckout, LifecycleRefusal, removeCheckout } from './lifecycle.ts';

const CHECKOUT = '/nonexistent/corvidae';

/** A runner that records commands and answers `wt` with `wt`, everything else with success. */
function recorder(wt: RunnerResult) {
  const calls: string[][] = [];
  const runner: Runner = (command) => {
    calls.push([...command]);
    return command[0] === 'wt' ? wt : { code: 0, stdout: '', stderr: '' };
  };
  return { calls, runner };
}

const ok: RunnerResult = { code: 0, stdout: '', stderr: '' };
const path = join(CHECKOUT, '.claude', 'worktrees', 'alpha');

describe('createCheckout', () => {
  test('runs wt without its project hooks and never approves them on the owner’s behalf', () => {
    const { calls, runner } = recorder(ok);
    expect(
      createCheckout({ checkout: CHECKOUT, branch: 'b', base: 'origin/main', path }, runner),
    ).toBe('wt');
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain('--no-hooks');
    expect(calls[0]).not.toContain('--yes');
  });

  test('falls back to git worktree add only when wt is not installed', () => {
    const { calls, runner } = recorder({ code: 127, stdout: '', stderr: 'wt: not found' });
    expect(
      createCheckout({ checkout: CHECKOUT, branch: 'b', base: 'origin/main', path }, runner),
    ).toBe('git');
    expect(calls[1]).toEqual(['git', 'worktree', 'add', '-b', 'b', path, 'origin/main']);
  });

  test('a wt failure is not papered over with git', () => {
    const { calls, runner } = recorder({ code: 1, stdout: '', stderr: 'branch exists' });
    expect(() =>
      createCheckout({ checkout: CHECKOUT, branch: 'b', base: 'origin/main', path }, runner),
    ).toThrow(LifecycleRefusal);
    expect(calls).toHaveLength(1);
  });
});

describe('removeCheckout', () => {
  test('keeps the branch and never forces a dirty worktree', () => {
    const { calls, runner } = recorder(ok);
    removeCheckout({ checkout: CHECKOUT, path }, runner);
    expect(calls[0]).toContain('--no-delete-branch');
    expect(calls[0]).not.toContain('--force');
    expect(calls[0]).not.toContain('--force-delete');
  });

  test('a refusal from wt removes nothing else', () => {
    const { calls, runner } = recorder({ code: 1, stdout: '', stderr: 'has uncommitted changes' });
    expect(() => removeCheckout({ checkout: CHECKOUT, path }, runner)).toThrow('uncommitted');
    expect(calls).toHaveLength(1);
  });
});
