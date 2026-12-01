// Chef remote Git: the one deadline every Chef Git command that touches the network runs under
// (COR-2929). A `git fetch` that waits on a resolver that never answers once held a delivery
// preflight for 922 seconds and hid an infrastructure failure behind an approved candidate and
// finished local checks. A command that outlives the deadline is ended and reported as `timedOut`,
// which every caller reads as a failure naming the operation, never as an empty result.
//
// This module is a library; it has no command line.

import type { Runner, RunnerResult } from './process-runner.ts';

/** How long one network Git command (`fetch`, `push`, `ls-remote`) may run before it is ended. */
export const REMOTE_GIT_DEADLINE_MILLISECONDS = 60_000;

const NETWORK_VERBS: ReadonlySet<string> = new Set(['fetch', 'push', 'ls-remote']);

/**
 * A `git` function over `runner` in `cwd` that bounds each network verb by
 * `REMOTE_GIT_DEADLINE_MILLISECONDS` and leaves every local verb unbounded.
 */
export function remoteGit(
  runner: Runner,
  cwd: string | undefined,
): (...args: string[]) => RunnerResult {
  return (...args) =>
    runner(['git', ...args], {
      ...(cwd === undefined ? {} : { cwd }),
      ...(NETWORK_VERBS.has(args[0] ?? '')
        ? { timeoutMilliseconds: REMOTE_GIT_DEADLINE_MILLISECONDS }
        : {}),
    });
}
