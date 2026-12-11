/**
 * Create and remove Corvidae worktrees through Worktrunk for automation (chef's
 * `scripts/chef/worktree.ts`). Worktrunk's own `pre-start` and `pre-remove` hooks
 * (`.config/wt.toml`) run the bootstrap and `dev.ts stop` for a person at the terminal;
 * automation runs `wt` with `--no-hooks` and the same steps itself, because Worktrunk refuses
 * unapproved project hooks when it has no terminal to ask on, and approving them is the owner's
 * decision (`wt config approvals add`), never an agent's: nothing here passes `--yes`.
 *
 * When `wt` is not installed, both operations fall back to plain `git worktree`.
 *
 * Claude Code's own worktrees (`--worktree`, `isolation: worktree`) are left to Claude Code: with a
 * `WorktreeCreate` hook in place, Claude Code 2.1.345 no longer removed a finished subagent's clean
 * worktree and never called `WorktreeRemove`, so every isolated subagent would leave a checkout
 * behind (documentation/repository/worktree-lifecycle.md).
 *
 * @module lifecycle
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defaultRunner, type Runner, type RunnerResult } from '../chef/process-runner.ts';

export class LifecycleRefusal extends Error {}

function detail(result: RunnerResult): string {
  return (result.stderr.trim() || result.stdout.trim()).split('\n').slice(-3).join(' | ');
}

/** Whether `result` says the program was not found (the runner reports a failed spawn as 127). */
function notInstalled(result: RunnerResult): boolean {
  return result.code === 127;
}

export interface CreateCheckoutOptions {
  /** The main checkout, where Worktrunk and Git run. */
  checkout: string;
  branch: string;
  /** The ref the branch starts from, such as `origin/main`. */
  base: string;
  /** The absolute path of the new worktree. */
  path: string;
}

/**
 * Create the worktree at `options.path` on a new branch, without Worktrunk's hooks; returns which
 * tool created it. Throws `LifecycleRefusal` on failure: only a missing `wt` falls back to Git.
 */
export function createCheckout(
  options: CreateCheckoutOptions,
  runner: Runner = defaultRunner,
): 'wt' | 'git' {
  if (existsSync(options.path)) throw new LifecycleRefusal(`${options.path} already exists.`);
  const created = runner(
    [
      'wt',
      '-C',
      options.checkout,
      'switch',
      '--create',
      options.branch,
      '--base',
      options.base,
      '--path',
      options.path,
      '--no-cd',
      '--no-hooks',
    ],
    { cwd: options.checkout },
  );
  if (created.code === 0) return 'wt';
  if (!notInstalled(created))
    throw new LifecycleRefusal(
      `wt switch --create ${options.branch} failed (exit ${created.code}): ${detail(created)}`,
    );
  const added = runner(
    ['git', 'worktree', 'add', '-b', options.branch, options.path, options.base],
    { cwd: options.checkout },
  );
  if (added.code !== 0)
    throw new LifecycleRefusal(`git worktree add failed (exit ${added.code}): ${detail(added)}`);
  return 'git';
}

/** Stop the worktree's development host (`dev.ts stop`), refusing when one is left running. */
export function stopCheckout(path: string, runner: Runner = defaultRunner): void {
  const stopped = runner(['bun', join(import.meta.dir, 'dev.ts'), 'stop'], { cwd: path });
  if (stopped.code !== 0)
    throw new LifecycleRefusal(
      `dev.ts stop in ${path} refused (exit ${stopped.code}): ${detail(stopped)}`,
    );
}

/**
 * Remove the clean worktree at `path` and keep its branch (the caller deletes branches), without
 * Worktrunk's hooks: the caller has stopped the development host already. Worktrunk and Git both
 * refuse a dirty worktree, and nothing here forces it.
 */
export function removeCheckout(
  options: { checkout: string; path: string },
  runner: Runner = defaultRunner,
): 'wt' | 'git' {
  const removed = runner(
    [
      'wt',
      '-C',
      options.checkout,
      'remove',
      options.path,
      '--foreground',
      '--no-hooks',
      '--no-delete-branch',
    ],
    { cwd: options.checkout },
  );
  if (removed.code === 0) return 'wt';
  if (!notInstalled(removed))
    throw new LifecycleRefusal(
      `wt remove ${options.path} failed (exit ${removed.code}): ${detail(removed)}`,
    );
  const fallback = runner(['git', 'worktree', 'remove', options.path], { cwd: options.checkout });
  if (fallback.code !== 0)
    throw new LifecycleRefusal(
      `git worktree remove failed (exit ${fallback.code}): ${detail(fallback)}`,
    );
  return 'git';
}
