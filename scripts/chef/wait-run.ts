#!/usr/bin/env bun
// Chef run waiter: reads one GitHub Actions run record per interval, then reads the completed
// attempt's paginated jobs and prints their conclusions.
// Never use `gh run watch`: it polls every few seconds, and loops of it from many sessions
// drained the account's 5000-call API limit to zero on 2026-11-17. Before each poll this reads
// `gh api rate_limit`, which costs nothing, and when fewer than 500 calls remain it sleeps until
// the limit resets.
//
// Usage:
//   bun scripts/chef/wait-run.ts <run id> [--interval-seconds 180] [--json]
//
// `--interval-seconds` defaults to 180 and is at least 60.
//
// Exit codes: 0 the run succeeded, 1 it finished without success, 2 invalid CLI usage or GitHub
// could not be read.

import { GitHubRateLimitError, rateLimitedRunner } from './github-rate-limit.ts';
import {
  defaultRunner,
  emitResult,
  parseOptions,
  type Runner,
  UsageError,
} from './process-runner.ts';

export { UsageError };

export const DEFAULT_INTERVAL_SECONDS = 180;
export const MINIMUM_INTERVAL_SECONDS = 60;
/** Below this many remaining core calls, wait for the reset before polling. */
export const RATE_LIMIT_FLOOR = 500;
/** Seconds past the reset before the next poll, so the new window has begun. */
const RESET_MARGIN_SECONDS = 5;
const RUN_STATUSES = new Set([
  'queued',
  'in_progress',
  'pending',
  'requested',
  'waiting',
  'completed',
]);
const CONCLUSIONS = new Set([
  'action_required',
  'cancelled',
  'failure',
  'neutral',
  'skipped',
  'stale',
  'success',
  'timed_out',
  'startup_failure',
]);

export interface WaitDependencies {
  runner: Runner;
  /** Resolves after `seconds`; tests substitute one that returns at once. */
  sleep: (seconds: number) => Promise<void>;
  /** The current time in seconds since the epoch. */
  now: () => number;
}

export interface JobConclusion {
  name: string;
  conclusion: string;
}

export interface WaitResult {
  run: string;
  conclusion: string;
  jobs: JobConclusion[];
  polls: number;
  rateLimitWaits: number;
}

/** The seconds to wait for the rate limit to reset, or 0 when enough calls remain or it is unreadable. */
export function rateLimitWait(runner: Runner, now: number): number {
  const result = runner([
    'gh',
    'api',
    'rate_limit',
    '--jq',
    '.resources.core | "\\(.remaining) \\(.reset)"',
  ]);
  if (result.code !== 0) return 0;
  const [remaining, reset] = result.stdout.trim().split(' ').map(Number);
  if (remaining === undefined || reset === undefined) return 0;
  if (!Number.isFinite(remaining) || !Number.isFinite(reset) || remaining >= RATE_LIMIT_FLOOR)
    return 0;
  return Math.max(0, reset - now) + RESET_MARGIN_SECONDS;
}

function read(runner: Runner, id: string, stage: string, endpoint: string): unknown {
  try {
    const result = runner(['gh', 'api', endpoint]);
    if (result.code !== 0) throw new UsageError(`Run ${id} ${stage}: GitHub response unavailable.`);
    return JSON.parse(result.stdout) as unknown;
  } catch (error) {
    if (error instanceof GitHubRateLimitError)
      throw new UsageError(`Run ${id} ${stage}: ${error.message}`);
    if (error instanceof UsageError) throw error;
    throw new UsageError(`Run ${id} ${stage}: unreadable GitHub response.`);
  }
}

interface ProviderObject {
  id?: unknown;
  run_id?: unknown;
  run_attempt?: unknown;
  status?: unknown;
  conclusion?: unknown;
  name?: unknown;
  total_count?: unknown;
  jobs?: unknown;
}

function object(value: unknown): ProviderObject | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value
    : undefined;
}

function outcome(runner: Runner, id: string, attempt: number): JobConclusion[] {
  const jobs: JobConclusion[] = [];
  const ids = new Set<number>();
  let total: number | undefined;
  for (let page = 1; ; page++) {
    const response = object(
      read(
        runner,
        id,
        'jobs',
        `repos/{owner}/{repo}/actions/runs/${id}/attempts/${attempt}/jobs?per_page=100&page=${page}`,
      ),
    );
    const count = response?.total_count;
    const entries = response?.jobs;
    if (
      !Number.isSafeInteger(count) ||
      (count as number) < 0 ||
      !Array.isArray(entries) ||
      (total !== undefined && total !== count)
    )
      throw new UsageError(`Run ${id} jobs: inconsistent inventory.`);
    total = count as number;
    for (const entry of entries) {
      const job = object(entry);
      if (
        !Number.isSafeInteger(job?.id) ||
        (job?.id as number) < 1 ||
        ids.has(job?.id as number) ||
        String(job?.run_id) !== id ||
        job?.run_attempt !== attempt ||
        typeof job?.name !== 'string' ||
        !job.name ||
        typeof job?.conclusion !== 'string' ||
        !CONCLUSIONS.has(job.conclusion)
      )
        throw new UsageError(`Run ${id} jobs: inconsistent inventory.`);
      ids.add(job.id as number);
      jobs.push({ name: job.name, conclusion: job.conclusion });
    }
    if (jobs.length === total) return jobs;
    if (entries.length === 0 || jobs.length > total)
      throw new UsageError(`Run ${id} jobs: inconsistent inventory.`);
  }
}

/** Poll until the run is `completed`, then read its conclusion and jobs once. */
export async function waitForRun(
  id: string,
  intervalSeconds: number,
  dependencies: WaitDependencies,
): Promise<WaitResult> {
  const { sleep, now } = dependencies;
  const runner = rateLimitedRunner(dependencies.runner, () => now() * 1000);
  let polls = 0;
  let rateLimitWaits = 0;
  for (;;) {
    let wait: number;
    try {
      wait = rateLimitWait(runner, now());
    } catch (error) {
      if (error instanceof GitHubRateLimitError)
        throw new UsageError(`Run ${id} rate limit: ${error.message}`);
      throw error;
    }
    if (wait > 0) {
      rateLimitWaits += 1;
      await sleep(wait);
    }
    polls += 1;
    const record = object(read(runner, id, 'run', `repos/{owner}/{repo}/actions/runs/${id}`));
    if (
      !Number.isSafeInteger(record?.id) ||
      (record?.id as number) < 1 ||
      String(record?.id) !== id ||
      !Number.isSafeInteger(record?.run_attempt) ||
      (record?.run_attempt as number) < 1 ||
      typeof record?.status !== 'string' ||
      !RUN_STATUSES.has(record.status)
    )
      throw new UsageError(`Run ${id} run: invalid identity or status.`);
    if (record.status === 'completed') {
      if (typeof record.conclusion !== 'string' || !CONCLUSIONS.has(record.conclusion))
        throw new UsageError(`Run ${id} run: missing conclusion.`);
      return {
        run: id,
        conclusion: record.conclusion,
        jobs: outcome(runner, id, record.run_attempt as number),
        polls,
        rateLimitWaits,
      };
    }
    if (record.conclusion !== null) throw new UsageError(`Run ${id} run: inconsistent conclusion.`);
    await sleep(intervalSeconds);
  }
}

export function render(result: WaitResult): string {
  return [
    `run ${result.run}: ${result.conclusion}`,
    ...result.jobs.map((job) => `  ${job.name}: ${job.conclusion}`),
  ].join('\n');
}

export async function run(
  argv: string[],
  dependencies: WaitDependencies = {
    runner: defaultRunner,
    sleep: (seconds) => Bun.sleep(seconds * 1000),
    now: () => Math.floor(Date.now() / 1000),
  },
): Promise<{ code: number; output: string }> {
  const parsed = parseOptions(argv, { values: ['interval-seconds'], flags: ['json'] });
  const [id] = parsed.positionals;
  if (id === undefined || !/^[1-9]\d*$/.test(id) || parsed.positionals.length > 1)
    throw new UsageError('Usage: wait-run.ts <run id> [--interval-seconds 180] [--json]');
  const interval = Number(parsed.values['interval-seconds'] ?? DEFAULT_INTERVAL_SECONDS);
  if (!Number.isInteger(interval) || interval < MINIMUM_INTERVAL_SECONDS)
    throw new UsageError(
      `--interval-seconds needs an integer of at least ${MINIMUM_INTERVAL_SECONDS}.`,
    );
  const result = await waitForRun(id, interval, dependencies);
  return {
    code: result.conclusion === 'success' ? 0 : 1,
    output: parsed.flags.has('json') ? JSON.stringify(result) : render(result),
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
