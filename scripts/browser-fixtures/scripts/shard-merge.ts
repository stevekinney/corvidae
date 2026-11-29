import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import type { HostLoadReading } from './docker-baseline-runner.ts';
import {
  RESULTS_FILE_NAME,
  summarizePlaywrightResults,
  type SuiteResults,
} from './suite-results.ts';

export const SHARD_RECORD = 'shard.json';
export const MERGED_RECORD = 'run.json';

/** The metadata common to baseline refresh and visual capture shards. */
export type ShardRecord = {
  shard: number;
  total: number;
  sha: string;
  exitCode: number;
  hostLoad: { start: HostLoadReading; end: HostLoadReading };
};

type ShardMetadata = ShardRecord & Record<string, unknown>;
type Shard = { directory: string; record: ShardMetadata };

/** `--shard=<n>/<total>`, with `1 ≤ n ≤ total`; anything else throws. */
export function parseShardArgument(argument: string | undefined): { shard: number; total: number } {
  const match = /^--shard=(\d+)\/(\d+)$/.exec(argument ?? '');
  const shard = Number(match?.[1]);
  const total = Number(match?.[2]);
  if (
    !match ||
    !Number.isSafeInteger(shard) ||
    !Number.isSafeInteger(total) ||
    shard < 1 ||
    total < 1 ||
    shard > total
  ) {
    throw new Error(
      `Expected --shard=<n>/<total> with 1 ≤ n ≤ total, got ${argument ?? 'nothing'}.`,
    );
  }
  return { shard, total };
}

/**
 * The shards' Playwright reports as one summary: each read by the local refresh's own parser, so
 * a truncated or malformed report throws, then counts summed and lists concatenated in order.
 */
export function mergeSuiteResults(reports: readonly string[]): SuiteResults {
  const merged: SuiteResults = {
    expected: 0,
    unexpected: 0,
    flaky: 0,
    skipped: 0,
    failures: [],
    flakyTests: [],
    skippedTests: [],
    globalErrors: [],
    selected: 0,
    executed: 0,
    notRun: [],
  };
  for (const report of reports) {
    const results = summarizePlaywrightResults(report);
    merged.expected += results.expected;
    merged.unexpected += results.unexpected;
    merged.flaky += results.flaky;
    merged.skipped += results.skipped;
    merged.selected += results.selected;
    merged.executed += results.executed;
    merged.failures.push(...results.failures);
    merged.flakyTests.push(...results.flakyTests);
    merged.skippedTests.push(...results.skippedTests);
    merged.globalErrors.push(...results.globalErrors);
    merged.notRun.push(...results.notRun);
  }
  return merged;
}

function isLoadReading(value: unknown): value is HostLoadReading {
  return (
    typeof value === 'object' &&
    value !== null &&
    'oneMinuteLoad' in value &&
    typeof value.oneMinuteLoad === 'number' &&
    'logicalCpus' in value &&
    typeof value.logicalCpus === 'number'
  );
}

function isShardRecord(value: unknown): value is ShardMetadata {
  return (
    typeof value === 'object' &&
    value !== null &&
    'shard' in value &&
    typeof value.shard === 'number' &&
    Number.isSafeInteger(value.shard) &&
    'total' in value &&
    typeof value.total === 'number' &&
    Number.isSafeInteger(value.total) &&
    value.shard >= 1 &&
    value.shard <= value.total &&
    'sha' in value &&
    typeof value.sha === 'string' &&
    'exitCode' in value &&
    typeof value.exitCode === 'number' &&
    Number.isInteger(value.exitCode) &&
    'hostLoad' in value &&
    typeof value.hostLoad === 'object' &&
    value.hostLoad !== null &&
    'start' in value.hostLoad &&
    isLoadReading(value.hostLoad.start) &&
    'end' in value.hostLoad &&
    isLoadReading(value.hostLoad.end)
  );
}

/** Read and validate the complete shard set before callers write any merged output. */
export function readShardSet(
  inDirectory: string,
  sha: string,
): { shards: [Shard, ...Shard[]]; results: SuiteResults; exitCode: number } {
  const shards = readdirSync(inDirectory, { withFileTypes: true })
    .filter(
      (entry) => entry.isDirectory() && existsSync(join(inDirectory, entry.name, SHARD_RECORD)),
    )
    .map((entry) => {
      const directory = join(inDirectory, entry.name);
      const path = join(directory, SHARD_RECORD);
      const record: unknown = JSON.parse(readFileSync(path, 'utf8'));
      if (!isShardRecord(record)) throw new Error(`Invalid shard record in ${path}.`);
      return { directory, record };
    })
    .toSorted((left, right) => left.record.shard - right.record.shard);

  const first = shards[0];
  if (first === undefined) throw new Error('No shard artifact was found.');
  const { total } = first.record;
  if (shards.some(({ record }) => record.total !== total)) {
    throw new Error(
      `The shards disagree on their total: ${shards.map(({ record }) => `shard ${record.shard} of ${record.total}`).join(', ')}.`,
    );
  }

  let expected = 1;
  const reports = [];
  for (const { directory, record } of shards) {
    if (record.shard < expected)
      throw new Error(`shard ${record.shard} of ${total} appears more than once.`);
    if (record.shard > expected) throw missingShard(expected, total);
    expected += 1;
    if (record.sha !== sha)
      throw new Error(`shard ${record.shard} rendered commit ${record.sha}, not ${sha}.`);
    if (record.exitCode !== 0 && record.exitCode !== 1) {
      throw new Error(
        `shard ${record.shard} exited ${record.exitCode}; only a suite that completed (exit code 0 or 1) is merged.`,
      );
    }
    const report = join(directory, RESULTS_FILE_NAME);
    if (!existsSync(report))
      throw new Error(
        `shard ${record.shard} left no ${RESULTS_FILE_NAME}, so its run never completed.`,
      );
    reports.push(readFileSync(report, 'utf8'));
  }
  if (expected <= total) throw missingShard(expected, total);

  try {
    return {
      shards: [first, ...shards.slice(1)],
      results: mergeSuiteResults(reports),
      exitCode: shards.every(({ record }) => record.exitCode === 0) ? 0 : 1,
    };
  } catch (error) {
    throw new Error(
      `A shard's ${RESULTS_FILE_NAME} is not a complete Playwright report (${error instanceof Error ? error.message : String(error)}).`,
      { cause: error },
    );
  }
}

function missingShard(shard: number, total: number): Error {
  return new Error(`shard ${shard} of ${total} is missing; a crashed shard uploads nothing.`);
}
