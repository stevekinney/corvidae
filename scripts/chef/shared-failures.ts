// Shared failures: the recorded way for chef delivery to land a change whose evidence run is red
// only on jobs whose failure `main` already has (COR-2915).
//
// The coordinator names each such job explicitly, with its evidence, as
// `delivery-request.ts prepare --shared-failure "<job name>=<evidence>"` (repeatable). The evidence
// is one of:
//   - a `gate-run.ts control --json` result file in which the base fails (`shared` is true), and the
//     base's failing tests include every test the job failed on in the bound run; or
//   - the ID of a GitHub Actions run on another branch whose same job failed on the same test names.
// `prepare` verifies each entry against the failed bound run and refuses one that does not show the
// same failure. Entries enter the digest-pinned request. Delivery never infers a shared failure: a
// failed job without an entry still refuses, so a new failure can never pass silently.
//
// What covers a red run: every failed job of the bound run (the attempt the entries pin) has an
// entry, except `Evidence aggregate`, which fails whenever any other job does and passes only with at
// least one other failed job, every one covered. A job that was cancelled, or a run whose jobs could
// not be read, covers nothing.

import { readFileSync } from 'node:fs';
import { isAbsolute, resolve } from 'node:path';

import { readFailures, type FailedJob, type RunFailures } from './ci-compare.ts';
import type { CiEvidenceObservation } from './ci-evidence.ts';
import type { ProviderEvidenceTransport } from './evidence-transport.ts';
import { failedTestLimit } from './gate-run.ts';
import type { Runner } from './process-runner.ts';
import { digest } from './verification-plan.ts';

/** The job that fails when any other job of a run fails. */
const AGGREGATE_JOB = 'Evidence aggregate';

type SharedFailureEvidence =
  { kind: 'control'; file: string; sha256: string } | { kind: 'run'; runId: number };

/** One failed job of the bound run that the coordinator accepted as `main`'s own failure. */
export interface SharedFailure {
  job: string;
  evidence: SharedFailureEvidence;
  /** The bound run's failing tests (or failed steps) of this job, as read when the entry was accepted. */
  tests: string[];
  /** The failed run and attempt these entries apply to. */
  runId: number;
  attempt: number;
}

export class SharedFailureError extends Error {}

/** `<job name>=<evidence>`: the evidence is the text after the last `=`. */
export function parseSharedFailureArgument(
  text: string,
): { job: string; evidence: string } | string {
  const at = text.lastIndexOf('=');
  if (at < 1 || at === text.length - 1)
    return `--shared-failure "${text}" is not <job name>=<evidence>.`;
  return { job: text.slice(0, at).trim(), evidence: text.slice(at + 1).trim() };
}

const plain = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Structural validation of a request's recorded entries. */
export function validateSharedFailures(value: unknown): SharedFailure[] {
  const invalid = () => new SharedFailureError('delivery request has malformed shared failures');
  if (!Array.isArray(value) || value.length === 0) throw invalid();
  const seen = new Set<string>();
  for (const entry of value) {
    if (
      !plain(entry) ||
      typeof entry['job'] !== 'string' ||
      entry['job'].trim() === '' ||
      seen.has(entry['job']) ||
      !Array.isArray(entry['tests']) ||
      !entry['tests'].every((test) => typeof test === 'string') ||
      !Number.isSafeInteger(entry['runId']) ||
      !Number.isSafeInteger(entry['attempt']) ||
      !plain(entry['evidence'])
    )
      throw invalid();
    seen.add(entry['job']);
    const evidence = entry['evidence'];
    const control =
      evidence['kind'] === 'control' &&
      typeof evidence['file'] === 'string' &&
      isAbsolute(evidence['file']) &&
      typeof evidence['sha256'] === 'string' &&
      /^[0-9a-f]{64}$/.test(evidence['sha256']);
    const run = evidence['kind'] === 'run' && Number.isSafeInteger(evidence['runId']);
    if (!control && !run) throw invalid();
  }
  const [first] = value as SharedFailure[];
  if (
    (value as SharedFailure[]).some(
      (entry) => entry.runId !== first?.runId || entry.attempt !== first?.attempt,
    )
  )
    throw invalid();
  return value as SharedFailure[];
}

/**
 * Why a failed bound run is not covered by its recorded entries, or `undefined` when it is: every
 * failed job but the aggregate has an entry, and at least one such job failed.
 */
export function sharedFailureProblem(
  observation: CiEvidenceObservation,
  entries: readonly SharedFailure[],
): string | undefined {
  if (!('state' in observation) || observation.state !== 'failed')
    return 'the bound run is not a failed run';
  const first = entries[0];
  if (first === undefined) return 'no shared failure is recorded';
  if (observation.id !== first.runId || observation.attempt !== first.attempt)
    return `shared failures were accepted for run ${first.runId} attempt ${first.attempt}, not run ${observation.id} attempt ${observation.attempt}`;
  if (observation.failedJobs === undefined)
    return `the failed jobs of run ${observation.id} could not be read`;
  if (observation.unreadJobs !== undefined && observation.unreadJobs.length > 0)
    return `run ${observation.id} has cancelled jobs whose outcome is unread, so it cannot be covered: ${observation.unreadJobs.join(', ')}`;
  const failed = observation.failedJobs.filter((job) => job !== AGGREGATE_JOB);
  if (failed.length === 0)
    return `run ${observation.id} failed only at "${AGGREGATE_JOB}": no shared failure explains it`;
  const covered = new Set(entries.map((entry) => entry.job));
  const uncovered = failed.filter((job) => !covered.has(job));
  return uncovered.length === 0
    ? undefined
    : `run ${observation.id} failed jobs with no recorded shared failure: ${uncovered.join(', ')}`;
}

/**
 * The provider facts of a covered run, read as the aggregate would have them: the run, and each
 * covered job, count as green for the evidence obligations. `sharedFailureProblem` over an
 * authenticated observation is what proves the red is covered; this wrapper only stops that red
 * from reading as a failed obligation.
 */
export function sharedFailureTransport(
  transport: ProviderEvidenceTransport,
  entries: readonly SharedFailure[] | undefined,
): ProviderEvidenceTransport {
  const first = entries?.[0];
  if (entries === undefined || first === undefined) return transport;
  const covered = new Set(entries.map((entry) => entry.job));
  // The same conclusions `failedJobsOf` (ci-evidence-github.ts) counts as a failed job.
  const red = (conclusion: string) => conclusion === 'failure' || conclusion === 'timed_out';
  return {
    ...transport,
    run(id) {
      const run = transport.run(id);
      return id === first.runId && run.attempt === first.attempt && red(run.conclusion)
        ? { ...run, conclusion: 'success' }
        : run;
    },
    job(id, job) {
      const found = transport.job(id, job);
      return id === first.runId && covered.has(job) && red(found.conclusion)
        ? { ...found, conclusion: 'success' }
        : found;
    },
  };
}

/** The accepted entries as report lines. */
export function renderSharedFailures(entries: readonly SharedFailure[]): string[] {
  return entries.map((entry) => {
    const evidence =
      entry.evidence.kind === 'run'
        ? `run ${entry.evidence.runId} on another branch`
        : `control ${entry.evidence.file} (sha256 ${entry.evidence.sha256.slice(0, 12)})`;
    const tests = entry.tests.length === 0 ? 'no test names' : entry.tests.join('; ');
    return `shared failure accepted: ${entry.job} of run ${entry.runId}: evidence ${evidence}; failing ${tests}`;
  });
}

const sameSet = (left: readonly string[], right: readonly string[]): boolean =>
  left.length === right.length && left.every((value, index) => value === right[index]);

/**
 * Every failure of a job: its failing tests and its failed steps together (a later step runs under
 * `if: !cancelled()` and can fail beside a shared test), sorted. `tests` is the test part alone.
 */
function failureIdentity(job: FailedJob): {
  names: string[];
  tests: string[];
  steps: string[];
  problem?: string;
} {
  const none = { names: [], tests: [], steps: [] };
  if (job.unknown === true) return { ...none, problem: 'it has a test error with no identity' };
  let tests = job.tests;
  let steps = job.steps ?? [];
  if (job.failures !== undefined) {
    if (job.failures.some((failure) => failure.kind === 'unknown'))
      return { ...none, problem: 'it has a failure with no identity' };
    tests = job.failures.flatMap((failure) =>
      failure.kind === 'test' && failure.identity !== undefined ? [failure.identity] : [],
    );
    steps = job.failures.flatMap((failure) =>
      failure.kind === 'step'
        ? [`${failure.command ?? failure.step ?? 'step'}: ${failure.diagnostic ?? ''}`]
        : [],
    );
  }
  const names = [...tests, ...steps.map((step) => `step: ${step}`)].toSorted();
  if (names.length === 0) return { ...none, problem: 'its log names no failing test or step' };
  return { names, tests: [...tests].toSorted(), steps: [...steps].toSorted() };
}

function controlProblem(
  job: string,
  names: readonly string[],
  file: string,
): { evidence?: SharedFailureEvidence; problem?: string } {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    return { problem: `${job}: the control result ${file} cannot be read` };
  }
  let result: unknown;
  try {
    result = JSON.parse(text);
  } catch {
    return { problem: `${job}: the control result ${file} is not JSON` };
  }
  if (
    !plain(result) ||
    !Array.isArray(result['rows']) ||
    typeof result['baseFailures'] !== 'number' ||
    typeof result['shared'] !== 'boolean'
  )
    return { problem: `${job}: ${file} is not a gate-run.ts control --json result` };
  if (result['baseFailures'] < 1 || !result['shared'])
    return { problem: `${job}: the control's base did not fail, so the failure is not shared` };
  const baseTests = (
    result['rows'] as { tree?: unknown; exitCode?: unknown; failingTests?: unknown }[]
  )
    .filter((row) => row.tree === 'base' && row.exitCode !== 0 && Array.isArray(row.failingTests))
    .flatMap((row) => row.failingTests as string[]);
  const missing = names.filter(
    (name) => !baseTests.some((test) => name === test || name.endsWith(` › ${test}`)),
  );
  if (missing.length > 0)
    return {
      problem: `${job}: the control's base did not fail on ${missing.join('; ')} (a control records at most ${failedTestLimit} failing test names per run)`,
    };
  return { evidence: { kind: 'control', file, sha256: digest(text) } };
}

interface RunHead {
  headBranch: string;
  headSha: string;
}

function readRunHead(runner: Runner, repository: string, id: string): RunHead | undefined {
  const result = runner([
    'gh',
    'run',
    'view',
    id,
    '--repo',
    repository,
    '--json',
    'headBranch,headSha',
  ]);
  if (result.code !== 0) return undefined;
  try {
    const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
    return typeof parsed['headBranch'] === 'string' && typeof parsed['headSha'] === 'string'
      ? { headBranch: parsed['headBranch'], headSha: parsed['headSha'] }
      : undefined;
  } catch {
    return undefined;
  }
}

export interface SharedFailureContext {
  runner: Runner;
  repository: string;
  /** The delivery branch and head: evidence from a run of either is no control. */
  branch: string;
  head: string;
  /** The failed bound run, as the provider observed it. */
  observation: CiEvidenceObservation;
  /** Reads a run's failed jobs and tests; `ci-compare.ts`'s `readFailures` unless a test replaces it. */
  readRunFailures?: (id: string) => RunFailures;
}

/**
 * Verify each `<job>=<evidence>` argument against the failed bound run and return the entries to
 * record. Throws `SharedFailureError` for the first entry whose evidence does not show the same
 * failure.
 */
export function acceptSharedFailures(
  arguments_: readonly string[],
  context: SharedFailureContext,
): SharedFailure[] {
  const { observation } = context;
  if (!('state' in observation) || observation.state !== 'failed')
    throw new SharedFailureError(
      `--shared-failure needs a failed bound run, and run ${observation.id} is ${'state' in observation ? observation.state : 'green'}.`,
    );
  const read =
    context.readRunFailures ??
    ((id: string) => readFailures(context.runner, context.repository, id));
  const bound = read(String(observation.id));
  const entries: SharedFailure[] = [];
  for (const argument of arguments_) {
    const parsed = parseSharedFailureArgument(argument);
    if (typeof parsed === 'string') throw new SharedFailureError(parsed);
    const { job, evidence } = parsed;
    if (entries.some((entry) => entry.job === job))
      throw new SharedFailureError(`--shared-failure names "${job}" twice.`);
    if (job === AGGREGATE_JOB)
      throw new SharedFailureError(
        `"${AGGREGATE_JOB}" needs no entry: it is covered when every other failed job is.`,
      );
    if (!(observation.failedJobs ?? []).includes(job))
      throw new SharedFailureError(
        `${job}: it did not fail in run ${observation.id} (failed: ${(observation.failedJobs ?? []).join(', ') || 'none read'}).`,
      );
    const boundJob = bound.jobs.find((candidate) => candidate.name === job);
    if (boundJob === undefined)
      throw new SharedFailureError(`${job}: run ${observation.id} has no failed log for it.`);
    const identity = failureIdentity(boundJob);
    if (identity.problem !== undefined)
      throw new SharedFailureError(`${job}: it cannot be matched because ${identity.problem}.`);
    let recorded: SharedFailureEvidence;
    if (/^[1-9]\d*$/.test(evidence)) {
      if (Number(evidence) === observation.id)
        throw new SharedFailureError(`${job}: run ${evidence} is the bound run itself.`);
      const head = readRunHead(context.runner, context.repository, evidence);
      if (head === undefined)
        throw new SharedFailureError(`${job}: run ${evidence} could not be read.`);
      if (head.headBranch === context.branch || head.headSha === context.head)
        throw new SharedFailureError(`${job}: run ${evidence} is not on another branch.`);
      const other = read(evidence);
      if (other.conclusion !== 'failure' && other.conclusion !== 'timed_out')
        throw new SharedFailureError(
          `${job}: run ${evidence} did not fail (${other.conclusion || other.status}).`,
        );
      const otherJob = other.jobs.find((candidate) => candidate.name === job);
      if (otherJob === undefined)
        throw new SharedFailureError(`${job}: it did not fail in run ${evidence}.`);
      const otherIdentity = failureIdentity(otherJob);
      if (otherIdentity.problem !== undefined || !sameSet(otherIdentity.names, identity.names))
        throw new SharedFailureError(
          `${job}: run ${evidence} failed on ${otherIdentity.names.join('; ') || 'nothing nameable'}, not on ${identity.names.join('; ')}.`,
        );
      recorded = { kind: 'run', runId: Number(evidence) };
    } else {
      const file = resolve(evidence);
      // A control records failing test names only: it cannot show the same failed step.
      if (identity.steps.length > 0)
        throw new SharedFailureError(
          `${job}: it also failed ${identity.steps.join('; ')}, which a control cannot show; give a run on another branch that failed the same.`,
        );
      const controlled = controlProblem(job, identity.tests, file);
      if (controlled.evidence === undefined)
        throw new SharedFailureError(controlled.problem ?? `${job}: no usable evidence.`);
      recorded = controlled.evidence;
    }
    entries.push({
      job,
      evidence: recorded,
      tests: identity.names,
      runId: observation.id,
      attempt: observation.attempt,
    });
  }
  if (entries.length === 0) throw new SharedFailureError('no shared failure was given.');
  const problem = sharedFailureProblem(observation, entries);
  if (problem !== undefined) throw new SharedFailureError(problem);
  return entries.toSorted((left, right) => left.job.localeCompare(right.job));
}
