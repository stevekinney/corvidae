#!/usr/bin/env bun
/**
 * Create and remove Corvidae worktrees through Worktrunk, with the same bootstrap and stop steps
 * whoever asks. Worktrunk's own `pre-start` and `pre-remove` hooks (`.config/wt.toml`) run these
 * steps for a person at the terminal; automation calls Worktrunk with `--no-hooks` and runs them
 * itself, because Worktrunk refuses unapproved project hooks without a terminal to ask on, and
 * approving them is the owner's decision, never an agent's (`wt config approvals add`).
 *
 * Claude Code's `WorktreeCreate` and `WorktreeRemove` hooks (`.claude/settings.json`) call the two
 * hook commands below. `WorktreeCreate` replaces Claude Code's own `git worktree add` for
 * `--worktree`, `isolation: worktree` subagents and background sessions; it receives only a name.
 *
 *   bun scripts/worktree/lifecycle.ts claude-create   # hook input on standard input; prints the path
 *   bun scripts/worktree/lifecycle.ts claude-remove   # hook input on standard input
 *
 * `claude-create` makes `<main checkout>/.claude/worktrees/<name>` on a new branch
 * `worktree-<name>` from a freshly fetched `origin/<default>` (Claude Code's `worktree.baseRef`
 * default), then bootstraps it. Only the path goes to standard output, which Claude Code reads; a
 * failed bootstrap is reported on standard error and still returns the path, because a worktree
 * without dependencies is recoverable and a failed hook would stop every isolated subagent.
 *
 * `claude-remove` stops the worktree's development host (`dev.ts stop`) and removes it with `wt
 * remove`, which refuses a dirty worktree and deletes the branch only when it is merged. A refusal
 * exits 1 and leaves the worktree on disk.
 *
 * When `wt` is not installed, both fall back to plain `git worktree` and say so on standard error.
 *
 * @module lifecycle
 */

import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { defaultRunner, type Runner, type RunnerResult } from '../chef/process-runner.ts';
import { DEFAULT_CONFIGURATION_PATH, loadRepositoryConfig } from '../chef/repository-config.ts';
import { resolveMainCheckout } from '../chef/repository-locations.ts';

export class LifecycleRefusal extends Error {}

/** A worktree or branch name the scripts accept. */
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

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

export interface CreateCheckoutResult {
  path: string;
  /** `wt`, or `git` when Worktrunk is not installed. */
  createdWith: 'wt' | 'git';
}

/** Create the worktree at `options.path` on a new branch; throws `LifecycleRefusal` on failure. */
export function createCheckout(
  options: CreateCheckoutOptions,
  runner: Runner = defaultRunner,
): CreateCheckoutResult {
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
  if (created.code === 0) return { path: options.path, createdWith: 'wt' };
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
  return { path: options.path, createdWith: 'git' };
}

/** Run the bootstrap in `path`; returns its result so the caller decides what a failure means. */
function bootstrapCheckout(path: string, runner: Runner = defaultRunner): RunnerResult {
  return runner(['bun', join(import.meta.dir, 'bootstrap.ts'), path], { cwd: path });
}

/** Stop the worktree's development host, refusing when one is left running. */
export function stopCheckout(path: string, runner: Runner = defaultRunner): void {
  const stopped = runner(['bun', join(import.meta.dir, 'dev.ts'), 'stop'], { cwd: path });
  if (stopped.code !== 0)
    throw new LifecycleRefusal(
      `dev.ts stop in ${path} refused (exit ${stopped.code}): ${detail(stopped)}`,
    );
}

export interface RemoveCheckoutOptions {
  checkout: string;
  path: string;
  /** Keep the branch even if it is merged; chef deletes branches itself. */
  keepBranch: boolean;
}

/**
 * Remove the worktree at `path` (a clean one: Worktrunk and Git both refuse a dirty one), without
 * running Worktrunk's hooks: the caller has stopped the development host already.
 */
export function removeCheckout(
  options: RemoveCheckoutOptions,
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
      ...(options.keepBranch ? ['--no-delete-branch'] : []),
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

function hookInput(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new LifecycleRefusal('The hook input on standard input is not JSON.');
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new LifecycleRefusal('The hook input on standard input is not a JSON object.');
  return value as Record<string, unknown>;
}

export interface HookStreams {
  stdout: { write: (text: string) => unknown };
  stderr: { write: (text: string) => unknown };
}

/** `WorktreeCreate`: create, bootstrap, and print the path; resolves with the exit code. */
export function claudeCreate(
  input: string,
  streams: HookStreams,
  runner: Runner = defaultRunner,
  configPath: string = DEFAULT_CONFIGURATION_PATH,
): number {
  const fields = hookInput(input);
  const name = fields['name'];
  const cwd = typeof fields['cwd'] === 'string' ? fields['cwd'] : process.cwd();
  if (
    typeof name !== 'string' ||
    !SAFE_NAME.test(name) ||
    name.includes('..') ||
    name.endsWith('.lock')
  )
    throw new LifecycleRefusal(`The worktree name ${JSON.stringify(name)} is not a safe name.`);
  const config = loadRepositoryConfig(configPath);
  const checkout = resolveMainCheckout(runner, cwd);
  const base = `origin/${config.defaultBranch}`;
  const fetched = runner(['git', 'fetch', '--quiet', 'origin', config.defaultBranch], {
    cwd: checkout,
  });
  if (fetched.code !== 0)
    streams.stderr.write(
      `git fetch origin ${config.defaultBranch} failed, so ${base} is as last fetched: ${detail(fetched)}\n`,
    );
  const path = join(checkout, '.claude', 'worktrees', name);
  const created = createCheckout({ checkout, branch: `worktree-${name}`, base, path }, runner);
  if (created.createdWith === 'git')
    streams.stderr.write(
      'wt is not installed, so the worktree was created with git worktree add.\n',
    );
  const bootstrap = bootstrapCheckout(path, runner);
  if (bootstrap.code !== 0)
    streams.stderr.write(
      `The bootstrap failed (exit ${bootstrap.code}): ${detail(bootstrap)}. Run bun scripts/worktree/bootstrap.ts in ${path}.\n`,
    );
  streams.stdout.write(`${path}\n`);
  return 0;
}

/** `WorktreeRemove`: stop the host and remove the worktree; resolves with the exit code. */
export function claudeRemove(
  input: string,
  streams: HookStreams,
  runner: Runner = defaultRunner,
): number {
  const fields = hookInput(input);
  const path = fields['worktree_path'];
  if (typeof path !== 'string' || path === '')
    throw new LifecycleRefusal('The hook input names no worktree_path.');
  if (!existsSync(path)) return 0;
  const checkout = resolveMainCheckout(runner, path);
  stopCheckout(path, runner);
  if (removeCheckout({ checkout, path, keepBranch: false }, runner) === 'git')
    streams.stderr.write(
      'wt is not installed, so the worktree was removed with git worktree remove and its branch kept.\n',
    );
  return 0;
}

if (import.meta.main) {
  const [command, ...rest] = process.argv.slice(2);
  const run =
    command === 'claude-create'
      ? claudeCreate
      : command === 'claude-remove'
        ? claudeRemove
        : undefined;
  if (run === undefined || rest.length > 0) {
    process.stderr.write(
      'Usage: bun scripts/worktree/lifecycle.ts <claude-create|claude-remove> < hook-input.json\n',
    );
    process.exitCode = 2;
  } else {
    try {
      process.exitCode = run(await Bun.stdin.text(), process);
    } catch (error) {
      // Any failure is this hook's failure: Claude Code reads the exit code, and the reason goes
      // to standard error, where it is shown.
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
  }
}
