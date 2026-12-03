#!/usr/bin/env bun
// Chef design-review round counter: bounds design review to one full round plus one narrow look per
// branch, then returns NEEDS_JUDGMENT. On 2026-11-17 one pull request took three rounds, two spot
// checks and nine workers, and each correction broke what the previous round had accepted; the cap
// was prose in three places and no script counted. Validate the review evidence before counting.
//
// Usage:
//   bun scripts/chef/design-rounds.ts dispatch --branch <name> --head <sha>
//                                     (--diff <directory> | --capture <directory>)
//                                     [--state-directory <directory>] [--json]
//   bun scripts/chef/design-rounds.ts status --branch <name> [--state-directory <directory>] [--json]
//
// Run `dispatch` before each `design-reviewer` dispatch. `--capture` is the capture directory of the
// round, whose `summary.json` must hold `coverage.complete: true`, which
// `bun scripts/design-review-capture.ts --expect <expected-captures.json>` writes, as does a hosted
// named capture dispatched with an `expectation` (`design-review-capture.yml`); a hosted one also
// records the revision it rendered, which must be `--head`. `--diff` uses the
// compare artifact's `review-input.json` and spends a round only if screens changed. The count lives in
// `design-rounds.json` under the main checkout's `tmp/chef/execution-state`, never in a worktree, so
// a worker's fresh checkout cannot reset it. A round is the branch head (`--head`): dispatching the
// same head again, or recapturing it elsewhere, is the same round (a malformed verdict sent back to
// the same reviewer), so only a new commit can spend the next round.
//
// Exit codes: 0 the round may be dispatched; 1 the round was refused (incomplete coverage or the
// rounds are spent: NEEDS_JUDGMENT); 2 invalid usage.

import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { hostname } from 'node:os';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

import { wideCaptureHint } from '../../applications/interborough/scripts/design-review-rows.ts';
import { processStartTime } from '../../packages/process-lease/src/index.ts';
import { acquireDirectoryLock } from '../directory-lock.ts';
import { emitResult, parseOptions, requireOption, UsageError } from './process-runner.ts';
import { resolveMainCheckout } from './repository-locations.ts';

/** One full round, then one narrow look. */
export const ROUND_LIMIT = 2;

/** What each counted round is called. */
const ROUND_NAMES = ['full round', 'narrow look'] as const;

const REVIEW_IMAGES = {
  changed: ['before', 'after', 'diff'],
  added: ['after'],
  removed: ['before'],
  resized: ['before', 'after'],
} as const;

const FULL_SHA = /^[0-9a-f]{40}$/;

interface BranchRounds {
  rounds: { head: string; capture: string }[];
}

interface RoundsFile {
  version: 1;
  branches: Record<string, BranchRounds>;
}

export interface RoundsDependencies {
  /** The directory that holds `design-rounds.json`; defaults to the main checkout's execution state. */
  stateDirectory?: string;
  /** Serializes the read-count-write; defaults to the directory lock. A test stands in a plain call. */
  withLock?: <T>(stateDirectory: string, operation: () => T) => Promise<T>;
}

function stateDirectoryOf(
  parsedValue: string | undefined,
  dependencies: RoundsDependencies,
): string {
  return resolve(
    dependencies.stateDirectory ??
      parsedValue ??
      join(resolveMainCheckout(), 'tmp', 'chef', 'execution-state'),
  );
}

function readRounds(path: string): RoundsFile {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    return { version: 1, branches: Object.create(null) as Record<string, BranchRounds> };
  }
  const parsed = JSON.parse(text) as Partial<RoundsFile> | null;
  if (parsed === null || parsed.version !== 1 || typeof parsed.branches !== 'object')
    throw new UsageError(`${path} is not a design-rounds file; fix or remove it.`);
  const branches = Object.create(null) as Record<string, BranchRounds>;
  for (const [name, value] of Object.entries(parsed.branches))
    branches[name] = { rounds: Array.isArray(value?.rounds) ? value.rounds : [] };
  return { version: 1, branches };
}

function roundsOf(file: RoundsFile, branch: string): BranchRounds {
  return Object.hasOwn(file.branches, branch)
    ? (file.branches[branch] as BranchRounds)
    : { rounds: [] };
}

/**
 * A capture's coverage verdict from its `summary.json`: complete, or the reason it is not. A hosted
 * capture's coverage also names the revision it rendered, which must be the head being reviewed.
 */
function coverageProblem(capture: string, head: string): string | undefined {
  let summary: {
    coverage?: {
      complete?: unknown;
      missing?: unknown;
      expected?: unknown;
      candidate?: unknown;
      problems?: unknown;
    };
  };
  try {
    summary = JSON.parse(readFileSync(join(capture, 'summary.json'), 'utf8'));
  } catch {
    return `${capture} has no readable summary.json; capture with design-review-capture.ts --expect <expected-captures.json>`;
  }
  const coverage = summary.coverage;
  if (coverage === undefined || typeof coverage.complete !== 'boolean')
    return `${capture} was captured without --expect, so its coverage is unproven`;
  if (!(typeof coverage.expected === 'number' && coverage.expected > 0))
    return `${capture} expected no captures, so its coverage proves nothing`;
  const { candidate, problems } = coverage;
  if (candidate !== undefined) {
    const captured = typeof candidate === 'string' ? candidate : 'an unreadable revision';
    if (!captured.toLowerCase().startsWith(head))
      return `${capture} captured ${captured}, not --head ${head}: capture the head being reviewed`;
  }
  if (coverage.complete) return undefined;
  const list = Array.isArray(coverage.missing) ? (coverage.missing as { width?: unknown }[]) : [];
  if (Array.isArray(problems) && problems.length > 0)
    return `the capture's evidence does not hold: ${problems.join('; ')}`;
  const hint = wideCaptureHint(list);
  return `the capture is missing ${list.length} declared state(s); each is named in its summary.json under coverage.missing${hint === undefined ? '' : `. ${hint}`}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isInside(directory: string, path: string): boolean {
  const location = relative(directory, path);
  return (
    location !== '' &&
    location !== '..' &&
    !location.startsWith(`..${sep}`) &&
    !isAbsolute(location)
  );
}

function artifactFile(directory: string, name: string): string {
  const path = resolve(directory, name);
  if (isAbsolute(name) || !isInside(directory, path))
    throw new Error(`${name} resolves outside the compare artifact`);
  let canonicalPath: string;
  try {
    canonicalPath = realpathSync(path);
  } catch {
    throw new Error(`${name} is missing from the compare artifact`);
  }
  if (!isInside(directory, canonicalPath))
    throw new Error(`${name} resolves outside the compare artifact`);
  if (!statSync(canonicalPath).isFile())
    throw new Error(`${name} is not a regular file in the compare artifact`);
  return path;
}

/** The compare workflow orders the screens and names the files to open for each status. */
function readReviewImages(diff: string, head: string) {
  const directory = realpathSync(diff);
  const path = artifactFile(directory, 'review-input.json');
  const input: unknown = JSON.parse(readFileSync(path, 'utf8'));
  if (!isRecord(input)) throw new Error('Expected a JSON object');
  const { beforeSha, afterSha, autoPass, screens } = input;
  if (typeof beforeSha !== 'string' || !FULL_SHA.test(beforeSha))
    throw new Error('beforeSha must be a full commit SHA');
  if (typeof afterSha !== 'string' || !FULL_SHA.test(afterSha) || afterSha !== head)
    throw new Error('afterSha must be a full commit SHA matching --head');
  if (!Array.isArray(screens)) throw new Error('screens must be an array');
  if (autoPass !== (screens.length === 0))
    throw new Error('autoPass must be true exactly when screens is empty');

  const images = screens.flatMap((screen: unknown, index) => {
    if (!isRecord(screen) || typeof screen['viewport'] !== 'string' || !screen['viewport'].trim())
      throw new Error(`screens[${index}] needs a viewport name`);
    const { viewport, status } = screen;
    if (!isReviewStatus(status))
      throw new Error(`${viewport} has an unsupported status: ${JSON.stringify(status)}`);
    return REVIEW_IMAGES[status].map((kind) => {
      const name = screen[kind];
      if (
        typeof name !== 'string' ||
        !name.endsWith('.png') ||
        ['\r', '\n', '\0'].some((character) => name.includes(character))
      )
        throw new Error(`${viewport} needs a ${kind} PNG path`);
      return artifactFile(directory, name);
    });
  });
  return { beforeSha, images };
}

function isReviewStatus(status: unknown): status is keyof typeof REVIEW_IMAGES {
  return typeof status === 'string' && Object.hasOwn(REVIEW_IMAGES, status);
}

async function underLock<T>(stateDirectory: string, operation: () => T): Promise<T> {
  const lockDirectory = join(stateDirectory, 'locks', 'design-rounds');
  mkdirSync(join(stateDirectory, 'locks'), { recursive: true });
  const pidStartedAt = processStartTime(process.pid);
  const lock = await acquireDirectoryLock({
    lockDirectory,
    holder: {
      pid: process.pid,
      ...(pidStartedAt === undefined ? {} : { pidStartedAt }),
      command: 'chef design-rounds',
      cwd: process.cwd(),
      acquiredAt: new Date().toISOString(),
    },
    pollIntervalMs: 5,
  });
  try {
    return operation();
  } finally {
    await lock.release();
  }
}

function save(path: string, file: RoundsFile): void {
  const temporary = `${path}.${process.pid}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(file, null, 2)}\n`);
  renameSync(temporary, path);
}

function report(
  json: boolean,
  code: number,
  fields: Record<string, unknown>,
  text: string,
): { code: number; output: string } {
  return { code, output: json ? JSON.stringify({ ok: code === 0, ...fields }) : text };
}

export async function runRounds(
  argv: string[],
  dependencies: RoundsDependencies = {},
): Promise<{ code: number; output: string }> {
  const parsed = parseOptions(argv, {
    values: ['branch', 'capture', 'diff', 'head', 'state-directory'],
    flags: ['json'],
  });
  const [command] = parsed.positionals;
  if (parsed.positionals.length !== 1 || (command !== 'dispatch' && command !== 'status'))
    throw new UsageError(
      'Usage: design-rounds.ts dispatch --branch <name> --head <sha> (--diff <directory> | --capture <directory>) | status --branch <name> [--state-directory <directory>] [--json]',
    );
  const branch = requireOption(parsed, 'branch');
  const json = parsed.flags.has('json');

  if (command === 'status') {
    const stateDirectory = stateDirectoryOf(parsed.values['state-directory'], dependencies);
    const path = join(stateDirectory, 'design-rounds.json');
    mkdirSync(stateDirectory, { recursive: true });
    const used = roundsOf(readRounds(path), branch).rounds.length;
    return report(
      json,
      0,
      { branch, used, limit: ROUND_LIMIT },
      `${branch}: ${used} of ${ROUND_LIMIT} design-review rounds used.`,
    );
  }

  const diff = parsed.values['diff'];
  if (diff !== undefined && parsed.values['capture'] !== undefined) {
    const reason = '--diff cannot be combined with --capture';
    return report(json, 1, { branch, counted: false, reason }, reason);
  }
  const capture = resolve(diff ?? requireOption(parsed, 'capture'));
  // A round is a head: recapturing the same commit into another directory is the same round, so the
  // count cannot be reset by capturing again.
  const head = requireOption(parsed, 'head').toLowerCase();
  if (!/^[0-9a-f]{7,40}$/.test(head))
    throw new UsageError('--head must be a commit SHA of 7 to 40 hexadecimal digits.');
  let comparison: ReturnType<typeof readReviewImages> | undefined;
  let problem: string | undefined;
  if (diff === undefined) {
    problem = coverageProblem(capture, head);
  } else {
    try {
      comparison = readReviewImages(capture, head);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      problem = `${join(capture, 'review-input.json')}: ${message}`;
    }
  }
  if (problem !== undefined)
    return report(
      json,
      1,
      { branch, counted: false, reason: problem },
      `Design round not counted and not dispatchable: ${problem}.`,
    );
  const images = comparison?.images;
  const evidence = images === undefined ? {} : { images };
  const imagePaths = images?.join('\n');
  const stateDirectory = stateDirectoryOf(parsed.values['state-directory'], dependencies);
  const path = join(stateDirectory, 'design-rounds.json');
  function decide() {
    const file = readRounds(path);
    const rounds = roundsOf(file, branch);
    const seen = rounds.rounds.findIndex((round) => round.head === head);
    const roundIndex = seen < 0 ? rounds.rounds.length : seen;
    if (
      comparison &&
      roundIndex === ROUND_LIMIT - 1 &&
      comparison.beforeSha !== rounds.rounds[0]?.head
    ) {
      const reason = `review-input.json beforeSha must match the first reviewed head ${rounds.rounds[0]?.head} for a narrow look`;
      return report(json, 1, { branch, counted: false, reason }, reason);
    }
    if (images?.length === 0)
      return report(
        json,
        0,
        { branch, autoPass: true, counted: false },
        'AUTO_PASS: no screen changed; dispatch no reviewer',
      );
    if (seen >= 0)
      return report(
        json,
        0,
        { branch, round: seen + 1, counted: false, repeat: true, ...evidence },
        imagePaths ??
          `${branch}: ${ROUND_NAMES[seen]} (round ${seen + 1} of ${ROUND_LIMIT}) already counted for head ${head}.`,
      );
    if (rounds.rounds.length >= ROUND_LIMIT)
      return report(
        json,
        1,
        { branch, status: 'NEEDS_JUDGMENT', used: rounds.rounds.length, limit: ROUND_LIMIT },
        `NEEDS_JUDGMENT: ${branch} has used its ${ROUND_LIMIT} design-review rounds (one full round and one narrow look). Stop dispatching reviewers; the coordinator decides which findings stand.`,
      );
    file.branches[branch] = { rounds: [...rounds.rounds, { head, capture }] };
    save(path, file);
    const round = rounds.rounds.length + 1;
    return report(
      json,
      0,
      { branch, round, name: ROUND_NAMES[round - 1], counted: true, host: hostname(), ...evidence },
      imagePaths ??
        `${branch}: ${ROUND_NAMES[round - 1]} (round ${round} of ${ROUND_LIMIT}) counted; dispatch the design-reviewer${round === ROUND_LIMIT ? ', on what changed since the last round only, and no further round follows' : ''}.`,
    );
  }

  // The round file is atomically replaced. A no-change decision only reads it.
  if (images?.length === 0) return decide();
  mkdirSync(stateDirectory, { recursive: true });
  return (dependencies.withLock ?? underLock)(stateDirectory, decide);
}

if (import.meta.main) {
  try {
    const result = await runRounds(Bun.argv.slice(2));
    emitResult(Bun.argv.slice(2), result);
    process.exitCode = result.code;
  } catch (error) {
    if (!(error instanceof UsageError)) throw error;
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 2;
  }
}
