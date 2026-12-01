// The saved result of a local focused-check run (COR-2972).
//
// `focused-checks.ts` prints its `--json` result to standard output, which an agent can lose when
// its command output is discarded or its shell outlives the tool call. The run therefore also
// saves the result under the checkout's git-ignored `tmp/chef/focused-checks/` directory, keyed by
// the exact commit it ran at, so a coordinator can read it before authorizing a repeat run.
//
// Two files per commit, so no interrupted attempt can replace a completed report with a claim:
//   <commit>.running.json  written when an attempt starts (its pid); removed when it completes
//   <commit>.json          written, atomically, only when an attempt completes
// A lookup reports `passed` only for a completed, clean, successful result for that exact commit.
// A running marker whose process is alive reads as `running`; one whose process is gone reads as
// `interrupted`. Neither reads as a pass, even when an older completed result exists.

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;

/** The directory below a checkout that holds the saved results. */
export function savedResultDirectory(root: string): string {
  return join(root, 'tmp', 'chef', 'focused-checks');
}

function completedPath(root: string, commit: string): string {
  return join(savedResultDirectory(root), `${commit}.json`);
}

function runningPath(root: string, commit: string): string {
  return join(savedResultDirectory(root), `${commit}.running.json`);
}

function requireCommit(commit: string): void {
  if (!COMMIT.test(commit)) throw new Error(`not a full commit SHA: ${commit}`);
}

/**
 * Records that an attempt for `commit` has started, owned by `pid`, and returns the attempt's
 * identity. Two attempts at one commit in one checkout overwrite each other's marker, so only the
 * attempt the marker names may remove it when it completes.
 */
export function beginAttempt(root: string, commit: string, pid: number = process.pid): string {
  requireCommit(commit);
  mkdirSync(savedResultDirectory(root), { recursive: true });
  const attempt = crypto.randomUUID();
  writeFileSync(runningPath(root, commit), JSON.stringify({ commit, pid, root, attempt }));
  return attempt;
}

/**
 * Saves the completed result of an attempt. `result` is the `--json` result of the run; the saved
 * file adds the checkout, the commit and the exit code, and is written whole or not at all. With
 * `attempt` (from `beginAttempt`) the running marker is removed only when it still names that
 * attempt, so a finished attempt never clears the marker of one that began after it.
 */
export function saveCompleted(
  root: string,
  commit: string,
  result: { ok: boolean; clean: boolean; code: number } & Record<string, unknown>,
  attempt?: string,
): void {
  requireCommit(commit);
  mkdirSync(savedResultDirectory(root), { recursive: true });
  const target = completedPath(root, commit);
  const staging = `${target}.${process.pid}.partial`;
  writeFileSync(staging, JSON.stringify({ ...result, checkout: root, commit, complete: true }));
  renameSync(staging, target);
  if (attempt !== undefined) {
    try {
      if (readJson(runningPath(root, commit))?.['attempt'] !== attempt) return;
    } catch {
      // An absent or unreadable marker has nothing of this attempt's to remove.
    }
  }
  rmSync(runningPath(root, commit), { force: true });
}

/** How a lookup found the result for one commit. */
export type SavedResult =
  | { status: 'passed'; code: number; checkout: string }
  | { status: 'failed'; code: number; checkout: string; failedSteps: string[] }
  | { status: 'unclean'; checkout: string }
  | { status: 'running'; pid: number }
  | { status: 'interrupted'; pid: number }
  | { status: 'mismatch'; found: string }
  | { status: 'missing' }
  | { status: 'unreadable'; reason: string };

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM means the process exists but belongs to another user.
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readJson(path: string): Record<string, unknown> | undefined {
  const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
  return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : undefined;
}

/**
 * The saved result for `commit` in the checkout at `root`. Never passes for a different commit, an
 * unfinished attempt, a dirty tree or a malformed file.
 */
export function lookupSavedResult(
  root: string,
  commit: string,
  alive: (pid: number) => boolean = isAlive,
): SavedResult {
  requireCommit(commit);
  try {
    if (existsSync(runningPath(root, commit))) {
      const marker = readJson(runningPath(root, commit));
      const pid = marker?.['pid'];
      // Signal 0 to pid 0 or a negative pid probes a process group, which always exists: only a
      // positive integer names a process.
      if (typeof pid !== 'number' || !Number.isInteger(pid) || pid < 1)
        return { status: 'unreadable', reason: 'the running marker names no process' };
      return { status: alive(pid) ? 'running' : 'interrupted', pid };
    }
    if (!existsSync(completedPath(root, commit))) return { status: 'missing' };
    const saved = readJson(completedPath(root, commit));
    if (saved === undefined) return { status: 'unreadable', reason: 'not a JSON object' };
    if (saved['commit'] !== commit)
      return {
        status: 'mismatch',
        found: typeof saved['commit'] === 'string' ? saved['commit'] : '',
      };
    if (saved['complete'] !== true) return { status: 'unreadable', reason: 'not marked complete' };
    const checkout = typeof saved['checkout'] === 'string' ? saved['checkout'] : root;
    const code = typeof saved['code'] === 'number' ? saved['code'] : 1;
    if (saved['ok'] === true && code === 0) {
      return saved['clean'] === true
        ? { status: 'passed', code, checkout }
        : { status: 'unclean', checkout };
    }
    const steps = Array.isArray(saved['steps']) ? (saved['steps'] as unknown[]) : [];
    const failedSteps = steps
      .filter(
        (step): step is { name: string; exitCode: number | null; signal?: string; hung?: true } =>
          typeof step === 'object' &&
          step !== null &&
          typeof (step as { name?: unknown }).name === 'string',
      )
      .filter(
        (step) =>
          step.signal !== undefined ||
          step.hung === true ||
          (step.exitCode !== null && step.exitCode !== 0),
      )
      .map((step) => step.name);
    return { status: 'failed', code, checkout, failedSteps };
  } catch (error) {
    return { status: 'unreadable', reason: error instanceof Error ? error.name : 'unknown error' };
  }
}

/** One line a coordinator reads, and whether the result is a pass. */
export function describeSavedResult(commit: string, result: SavedResult): string {
  switch (result.status) {
    case 'passed':
      return `focused-checks: saved result: passed at ${commit} (${result.checkout})`;
    case 'failed':
      return `focused-checks: saved result: failed at ${commit} (${result.checkout}), exit ${result.code}${
        result.failedSteps.length > 0 ? `, steps: ${result.failedSteps.join(', ')}` : ''
      }`;
    case 'unclean':
      return `focused-checks: saved result: the run at ${commit} passed on a tree that was not clean, so it vouches for nothing`;
    case 'running':
      return `focused-checks: saved result: an attempt at ${commit} is still running (pid ${result.pid}); wait for it instead of starting another`;
    case 'interrupted':
      return `focused-checks: saved result: the attempt at ${commit} was interrupted (pid ${result.pid} is gone) and left no result; rerun it`;
    case 'mismatch':
      return `focused-checks: saved result: the file for ${commit} records ${result.found === '' ? 'no commit' : result.found}, so it is not trusted`;
    case 'missing':
      return `focused-checks: saved result: none for ${commit} in this checkout`;
    case 'unreadable':
      return `focused-checks: saved result: unreadable for ${commit} (${result.reason})`;
  }
}
