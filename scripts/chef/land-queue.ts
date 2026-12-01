#!/usr/bin/env bun
// Chef landing queue: says, under the merge lock, whether a branch whose evidence was taken at
// commit E lands on the current `main`.
//
// Owner decision, 2026-11-21: a change with green evidence that merges into current `main` without
// a conflict lands; `main` moving while the evidence ran is not a reason to refuse it, and it never
// needs a new evidence run. The only reason a moved base refuses a landing is a merge conflict. So
// the rule is one `git merge-tree --write-tree` (`moved-base.ts`):
//   LAND      E merges into `main` cleanly: the tree that would land, and the commits `main` gained
//             since E's merge-base with it, which the head is merged onto;
//   CONFLICT  E conflicts with `main`: the conflicting paths. The worker merges `main` in and
//             returns a new head.
//
// Usage:
//   bun scripts/chef/land-queue.ts --evidence <sha> [--base origin/main] [--worktree <path>]
//                                  [--lock-directory <path>] [--json]
//
// The command is ADVISORY: its merge lock and fetch cover only the read, so a merge by another
// session after it returns can still make its answer stale. The binding decision is `direct-merge.ts`
// step 3, which merges the head into the base inside the merge lock the push holds, so the decision
// and the push are one critical section. Exit codes: 0 LAND, 3 CONFLICT, 2 invalid input.

import {
  OBJECT_READ_DEADLINE_MILLISECONDS,
  ON_DEMAND_RECOVERY_DOCUMENT,
} from './candidate-preflight.ts';
import { withMergeLock } from './merge-gate.ts';
import { describeConflicts, mergeHeadOnto } from './moved-base.ts';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  requireOption,
  type Runner,
  UsageError,
} from './process-runner.ts';
import { REMOTE_GIT_DEADLINE_MILLISECONDS } from './remote-git.ts';

export { UsageError };

export type LandVerdict = 'LAND' | 'CONFLICT';

export interface LandQueueResult {
  verdict: LandVerdict;
  evidence: string;
  mergeBase: string;
  mainHead: string;
  /** The commits `main` gained since the merge base, oldest first: what the head lands on top of. */
  mergedIn: string[];
  /** The tree that lands; present on LAND. */
  tree?: string;
  /** The conflicting paths, sorted; empty on LAND. */
  conflicts: string[];
}

/**
 * The error for a local Git read that outlived `OBJECT_READ_DEADLINE_MILLISECONDS` (COR-2939): the
 * object store can stall a reader with no network operation. It names the step and the candidate,
 * and nothing was written, so the candidate's saved receipt is exactly as it was.
 */
function blockedRead(args: readonly string[], candidate: string): UsageError {
  return new UsageError(
    `git ${args.join(' ')} for candidate ${candidate} did not return within ${OBJECT_READ_DEADLINE_MILLISECONDS} ms: a local object read is blocked (on macOS an on-demand, dataless object). The candidate and its saved receipt are unchanged; recover as ${ON_DEMAND_RECOVERY_DOCUMENT} describes.`,
  );
}

function git(
  runner: Runner,
  args: string[],
  cwd: string | undefined,
  candidate: string = args.join(' '),
): string {
  const result = runner(['git', ...args], {
    ...(cwd === undefined ? {} : { cwd }),
    timeoutMilliseconds: OBJECT_READ_DEADLINE_MILLISECONDS,
  });
  if (result.timedOut === true) throw blockedRead(args, candidate);
  if (result.code !== 0)
    throw new UsageError(
      `git ${args.join(' ')} failed: ${result.stderr.trim().split('\n')[0] ?? ''}`,
    );
  return result.stdout.trim();
}

/**
 * How long the queue's fetch of the default branch may run before it fails (COR-2929): the one
 * network deadline of `remote-git.ts`, named here because the queue's fetch is the preflight a
 * stalled resolver once held for 922 seconds.
 */
export const LAND_QUEUE_FETCH_DEADLINE_MILLISECONDS = REMOTE_GIT_DEADLINE_MILLISECONDS;

export interface FetchedRef {
  remote: string;
  branch: string;
  /** The full commit SHA the remote-tracking ref points at after the fetch. */
  sha: string;
}

/**
 * Fetches `branch` from `remote` within `LAND_QUEUE_FETCH_DEADLINE_MILLISECONDS` and returns the
 * full SHA of the fetched ref. A fetch that stalls or fails throws a `UsageError` that names the
 * operation (`fetch`), the remote and the retained `candidate`; nothing else has run by then, so
 * the candidate and its saved receipt are exactly as they were.
 */
export function fetchRemoteRef(
  runner: Runner,
  options: { remote: string; branch: string; candidate: string; cwd: string | undefined },
): FetchedRef {
  const { remote, branch, candidate, cwd } = options;
  const fetched = runner(['git', 'fetch', remote, branch], {
    ...(cwd === undefined ? {} : { cwd }),
    timeoutMilliseconds: LAND_QUEUE_FETCH_DEADLINE_MILLISECONDS,
  });
  const subject = `fetch of ${remote} ${branch} for candidate ${candidate}`;
  if (fetched.timedOut === true)
    throw new UsageError(
      `${subject} timed out after ${LAND_QUEUE_FETCH_DEADLINE_MILLISECONDS} ms: the remote did not answer. The candidate and its saved receipt are unchanged and no check was started; retry once connectivity returns.`,
    );
  if (fetched.code !== 0)
    throw new UsageError(
      `${subject} failed (exit ${fetched.code}): ${fetched.stderr.trim().split('\n')[0] ?? ''}`,
    );
  const sha = git(
    runner,
    ['rev-parse', '--verify', `refs/remotes/${remote}/${branch}^{commit}`],
    cwd,
    candidate,
  );
  return { remote, branch, sha };
}

/** What a read of the remote ref says about a push whose outcome is unknown. */
export type PushOutcome =
  { state: 'landed'; sha: string } | { state: 'absent'; sha: string | null } | { state: 'unread' };

/**
 * Reads the remote's own answer for `ref` with `git ls-remote`, within the same deadline, after a
 * push that timed out or otherwise reported no result. The caller makes this read before any
 * further push: `landed` when the remote holds `commit`, `absent` when it answered with another
 * value, `unread` when the read failed or stalled too.
 */
export function reconcileUnknownPush(
  runner: Runner,
  options: { remote: string; ref: string; commit: string; cwd: string | undefined },
): PushOutcome {
  const read = runner(['git', 'ls-remote', options.remote, options.ref], {
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    timeoutMilliseconds: LAND_QUEUE_FETCH_DEADLINE_MILLISECONDS,
  });
  if (read.code !== 0 || read.timedOut === true) return { state: 'unread' };
  const sha = read.stdout.split('\n')[0]?.split(/\s+/)[0] ?? '';
  const found = /^[0-9a-f]{40,64}$/.test(sha) ? sha : null;
  return found === options.commit
    ? { state: 'landed', sha: found }
    : { state: 'absent', sha: found };
}

export interface LandQueueOptions {
  runner: Runner;
  /** The commit the evidence was taken at. */
  evidence: string;
  /** The default branch as a ref, normally `origin/main`, fetched by the caller. */
  base?: string;
  cwd?: string | undefined;
}

/**
 * The verdict for one branch. Fakeable through `runner`: it only reads (`rev-parse`, `merge-base`,
 * `rev-list`, `merge-tree`), and callers hold the merge lock and have fetched `base`.
 */
export function landQueueVerdict(options: LandQueueOptions): LandQueueResult {
  const { runner, cwd } = options;
  const base = options.base ?? 'origin/main';
  const candidate = options.evidence;
  const read = (args: string[]) => git(runner, args, cwd, candidate);
  const evidence = read(['rev-parse', '--verify', `${options.evidence}^{commit}`]);
  const mainHead = read(['rev-parse', '--verify', `${base}^{commit}`]);
  const mergeBase = read(['merge-base', evidence, mainHead]);
  const mergedIn = read(['rev-list', '--reverse', `${mergeBase}..${mainHead}`])
    .split('\n')
    .filter(Boolean);
  let blocked = false;
  const merged = mergeHeadOnto(
    (...args: string[]) => {
      const result = runner(['git', ...args], {
        ...(cwd === undefined ? {} : { cwd }),
        timeoutMilliseconds: OBJECT_READ_DEADLINE_MILLISECONDS,
      });
      blocked ||= result.timedOut === true;
      return result;
    },
    mainHead,
    evidence,
  );
  if (blocked) throw blockedRead(['merge-tree'], candidate);
  if ('failure' in merged) throw new UsageError(merged.failure);
  const result = { evidence, mergeBase, mainHead, mergedIn };
  return 'conflicts' in merged
    ? { verdict: 'CONFLICT', ...result, conflicts: merged.conflicts.toSorted() }
    : { verdict: 'LAND', ...result, tree: merged.tree, conflicts: [] };
}

export function formatVerdict(result: LandQueueResult): string {
  const lines = [
    result.verdict,
    `evidence: ${result.evidence}`,
    `merge base: ${result.mergeBase}`,
    `main: ${result.mainHead} (${result.mergedIn.length} commits since the merge base)`,
  ];
  if (result.verdict === 'LAND') {
    lines.push('the head merges into main without a conflict: land without a new evidence run');
  } else {
    lines.push(
      `the head conflicts with main${describeConflicts(result.conflicts)}: merge main in and return a new head`,
    );
    for (const path of result.conflicts) lines.push(`  ${path}`);
  }
  return lines.join('\n');
}

export interface LandQueueDependencies {
  runner: Runner;
  /** Runs `action` holding the merge lock. */
  withLock: <T>(
    options: { worktree: string; lockDirectory: string | undefined },
    action: () => T,
  ) => Promise<T>;
}

export async function run(
  argv: string[],
  dependencies: LandQueueDependencies = {
    runner: defaultRunner,
    withLock: async (options, action) =>
      withMergeLock(
        {
          worktree: options.worktree,
          command: 'land-queue',
          lockDirectory: options.lockDirectory,
        },
        action,
      ),
  },
): Promise<{ code: number; output: string }> {
  const parsed = parseOptions(argv, {
    values: ['evidence', 'base', 'worktree', 'lock-directory'],
    flags: ['json'],
  });
  if (parsed.positionals.length > 0)
    throw new UsageError('land-queue.ts takes options only; see its header.');
  const evidence = requireOption(parsed, 'evidence');
  const worktree = parsed.values['worktree'] ?? process.cwd();
  const result = await dependencies.withLock(
    { worktree, lockDirectory: parsed.values['lock-directory'] },
    () => {
      const base = parsed.values['base'] ?? 'origin/main';
      // Fetch inside the lock: a commit another session landed a moment ago must be visible, or
      // the verdict is a wrong LAND.
      const remote = /^([\w.-]+)\/(.+)$/.exec(base);
      if (remote !== null)
        fetchRemoteRef(dependencies.runner, {
          remote: remote[1] ?? '',
          branch: remote[2] ?? '',
          candidate: evidence,
          cwd: worktree,
        });
      return landQueueVerdict({ runner: dependencies.runner, evidence, base, cwd: worktree });
    },
  );
  return {
    code: result.verdict === 'LAND' ? 0 : 3,
    output: parsed.flags.has('json') ? JSON.stringify(result) : formatVerdict(result),
  };
}

if (import.meta.main) {
  try {
    const { code, output } = await run(Bun.argv.slice(2));
    emitResult(Bun.argv.slice(2), { code, output });
    process.exitCode = code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
