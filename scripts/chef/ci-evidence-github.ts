import { createHash } from 'node:crypto';

import { unzipSync } from 'fflate';
import { candidatePreflight } from './candidate-preflight.ts';

import {
  CiDispatchNotSentError,
  CiEvidenceError,
  ciEvidenceRequestKey,
  type AutomaticPullRequestEvidenceRequest,
  type CiEvidenceObservation,
  type CiEvidenceProvider,
  type CiEvidenceRequest,
  type CiEvidenceRun,
} from './ci-evidence.ts';
import {
  createGitHubEvidenceTransport,
  type RawCommandResponse,
  type RawCommandTransport,
} from './evidence-provider.ts';
import { GitHubRateLimitError, rateLimitedRaw } from './github-rate-limit.ts';

interface GitHubObject {
  object?: unknown;
  id?: unknown;
  total_count?: unknown;
  workflow_runs?: unknown;
  jobs?: unknown;
  head_sha?: unknown;
  event?: unknown;
  name?: unknown;
  path?: unknown;
  display_title?: unknown;
  run_attempt?: unknown;
  run_id?: unknown;
  status?: unknown;
  conclusion?: unknown;
  pull_requests?: unknown;
  head?: unknown;
  base?: unknown;
  sha?: unknown;
  tree?: unknown;
  parents?: unknown;
  repository?: unknown;
  workflowPath?: unknown;
  workflowRevision?: unknown;
  requestKey?: unknown;
  planDigest?: unknown;
  candidate?: unknown;
  checkedRevision?: unknown;
  checkedTree?: unknown;
  runId?: unknown;
  attempt?: unknown;
  reports?: unknown;
  testFiles?: unknown;
  testCases?: unknown;
}

export interface GitReader {
  tree(revision: string): string | undefined;
  parents(revision: string): string[] | undefined;
}

export interface GitHubCiEvidenceProviderOptions {
  repository: string;
  /** A published branch, never an arbitrary SHA, used for workflow dispatch. */
  dispatchRef?: string;
  raw?: RawCommandTransport;
  git?: GitReader;
  cwd?: string;
  preflight?: typeof candidatePreflight;
}

interface Receipt {
  repository: string;
  event: string;
  workflowPath: string;
  workflowRevision: string;
  requestKey: string;
  planDigest: string;
  base: string;
  candidate: string;
  checkedRevision: string;
  checkedTree: string;
  runId: number;
  attempt: number;
  jobs: Record<string, 'success' | 'not-applicable'>;
  reports?: Record<string, { reports: number; testCases: number }>;
  testFiles?: string[];
}

const sha = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const digest = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const integer = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isSafeInteger(value) ? value : undefined;

function object(value: unknown): GitHubObject {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    throw new CiEvidenceError('authenticated GitHub response has invalid shape');
  return value;
}

function defaultRaw(): RawCommandTransport {
  return {
    run(argv) {
      const result = Bun.spawnSync(argv, { stdout: 'pipe', stderr: 'pipe' });
      return { exitCode: result.exitCode, stdout: result.stdout, stderr: result.stderr };
    },
  };
}

function defaultGit(cwd: string): GitReader {
  const output = (arguments_: string[]): string | undefined => {
    const result = Bun.spawnSync(['git', ...arguments_], { cwd, stdout: 'pipe', stderr: 'pipe' });
    return result.exitCode === 0 ? new TextDecoder().decode(result.stdout).trim() : undefined;
  };
  return {
    tree(revision) {
      return output(['rev-parse', '--verify', `${revision}^{tree}`]);
    },
    parents(revision) {
      const value = output(['show', '--no-patch', '--format=%P', revision]);
      return value === undefined ? undefined : value.split(' ').filter(sha);
    },
  };
}

function query(raw: RawCommandTransport, arguments_: string[]): GitHubObject {
  const result = raw.run(arguments_);
  if (result.exitCode !== 0) throw new CiEvidenceError('authenticated GitHub query failed');
  try {
    return object(JSON.parse(new TextDecoder().decode(result.stdout)));
  } catch (error) {
    if (error instanceof CiEvidenceError) throw error;
    throw new CiEvidenceError('authenticated GitHub response was not JSON');
  }
}

/** Reads every numbered page and rejects incomplete or inconsistent provider pagination. */
function pages(
  raw: RawCommandTransport,
  repository: string,
  path: string,
  key: 'workflow_runs' | 'jobs',
): GitHubObject[] {
  const values: GitHubObject[] = [];
  let expected: number | undefined;
  for (let page = 1; page <= 1000; page += 1) {
    const separator = path.includes('?') ? '&' : '?';
    const response = query(raw, [
      'gh',
      'api',
      `repos/${repository}/${path}${separator}per_page=100&page=${page}`,
    ]);
    const total = integer(response.total_count);
    const entries = response[key];
    if (total === undefined || !Array.isArray(entries))
      throw new CiEvidenceError('authenticated GitHub page has invalid shape');
    if (expected === undefined) expected = total;
    if (expected !== total || values.length + entries.length > expected)
      throw new CiEvidenceError('authenticated GitHub pagination is inconsistent');
    values.push(...entries.map(object));
    if (values.length === expected) return values;
    if (entries.length === 0)
      throw new CiEvidenceError('authenticated GitHub pagination is incomplete');
  }
  throw new CiEvidenceError('authenticated GitHub pagination exceeds limit');
}

function workflowFile(path: string): string {
  return path.startsWith('.github/workflows/') ? path.slice('.github/workflows/'.length) : path;
}

function pullRequestIdentity(run: GitHubObject): { head: string; base: string } | undefined {
  if (!Array.isArray(run.pull_requests) || run.pull_requests.length !== 1) return undefined;
  const pullRequest = object(run.pull_requests[0]);
  const head = object(pullRequest.head);
  const base = object(pullRequest.base);
  return sha(head.sha) && sha(base.sha) ? { head: head.sha, base: base.sha } : undefined;
}

function parseReceipt(value: unknown): Receipt {
  const receipt = object(value);
  const strings = [
    'repository',
    'event',
    'workflowPath',
    'workflowRevision',
    'requestKey',
    'planDigest',
    'base',
    'candidate',
    'checkedRevision',
    'checkedTree',
  ] as const;
  if (!strings.every((field) => typeof receipt[field] === 'string'))
    throw new CiEvidenceError('CI evidence receipt has invalid fields');
  const names = Object.keys(receipt);
  if (
    !names.every((name) =>
      [...strings, 'runId', 'attempt', 'jobs', 'reports', 'testFiles'].includes(name),
    ) ||
    !['runId', 'attempt', 'jobs'].every((name) => Object.hasOwn(receipt, name))
  )
    throw new CiEvidenceError('CI evidence receipt has an invalid contract');
  if (
    !sha(receipt.workflowRevision) ||
    !digest(receipt.planDigest) ||
    ![receipt.base, receipt.candidate, receipt.checkedRevision, receipt.checkedTree].every(sha) ||
    !Number.isSafeInteger(receipt.runId) ||
    (receipt.runId as number) < 1 ||
    !Number.isSafeInteger(receipt.attempt) ||
    (receipt.attempt as number) < 1
  )
    throw new CiEvidenceError('CI evidence receipt has invalid identity');
  const jobs = object(receipt.jobs);
  if (
    Object.keys(jobs).length === 0 ||
    !Object.entries(jobs).every(
      ([name, status]) =>
        /^[A-Za-z0-9_-]+$/.test(name) && (status === 'success' || status === 'not-applicable'),
    )
  )
    throw new CiEvidenceError('CI evidence receipt has an invalid job inventory');
  const reports = receipt.reports === undefined ? undefined : object(receipt.reports);
  if (
    reports !== undefined &&
    !Object.entries(reports).every(([name, summary]) => {
      const detail = object(summary);
      return (
        /^[A-Za-z0-9_.-]+$/.test(name) &&
        Number.isSafeInteger(detail.reports) &&
        (detail.reports as number) > 0 &&
        Number.isSafeInteger(detail.testCases) &&
        (detail.testCases as number) > 0
      );
    })
  )
    throw new CiEvidenceError('CI evidence receipt has invalid report summaries');
  if (
    receipt.testFiles !== undefined &&
    (!Array.isArray(receipt.testFiles) ||
      receipt.testFiles.length === 0 ||
      !receipt.testFiles.every(
        (path) => typeof path === 'string' && /^[A-Za-z0-9_./-]+\.test\.ts$/.test(path),
      ) ||
      new Set(receipt.testFiles).size !== receipt.testFiles.length)
  )
    throw new CiEvidenceError('CI evidence receipt has invalid observed test inventory');
  return receipt as unknown as Receipt;
}

const MAX_RECEIPT_BYTES = 64 * 1024;
/**
 * The `main.yml` jobs a dispatch may skip, by receipt key, with the name GitHub shows for the
 * skipped job: the scheduled visual capture, and the nightly-only suites a dispatch runs only with
 * `heavy_suites` (owner decision, 2026-12-01).
 */
const SKIPPABLE_DISPATCH_JOBS: Readonly<Record<string, string>> = {
  'visual-fixture-nightly': 'Visual fixture nightly',
  'tests-slow': 'Slow and integration tests',
  browser: 'Browser suites',
};

function readReceipt(bytes: Uint8Array, artifactDigest: string | undefined): Receipt {
  if (bytes.length === 0 || bytes.length > MAX_RECEIPT_BYTES)
    throw new CiEvidenceError('CI receipt archive exceeds its size bound');
  const computed = `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
  if (artifactDigest !== computed)
    throw new CiEvidenceError('CI receipt digest does not match authenticated artifact metadata');
  let files: Record<string, Uint8Array>;
  try {
    let entries = 0;
    files = unzipSync(bytes, {
      filter(entry) {
        entries++;
        if (entries !== 1 || entry.name !== 'ci-evidence-receipt.json')
          throw new CiEvidenceError('CI receipt artifact has an invalid inventory');
        if (entry.originalSize < 1 || entry.originalSize > MAX_RECEIPT_BYTES)
          throw new CiEvidenceError('CI receipt archive exceeds its expansion bound');
        return true;
      },
    });
  } catch (error) {
    if (error instanceof CiEvidenceError) throw error;
    throw new CiEvidenceError('CI receipt artifact is not a ZIP archive');
  }
  const content = files['ci-evidence-receipt.json'];
  if (
    content === undefined ||
    content.length > MAX_RECEIPT_BYTES ||
    Object.keys(files).length !== 1
  )
    throw new CiEvidenceError('CI receipt artifact has an invalid inventory');
  try {
    return parseReceipt(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)));
  } catch (error) {
    if (error instanceof CiEvidenceError) throw error;
    throw new CiEvidenceError('CI receipt artifact is not JSON');
  }
}

function bindsCheckout(
  request: CiEvidenceRequest,
  receipt: Receipt,
  git: GitReader,
  raw: RawCommandTransport,
): boolean {
  const localTree = git.tree(receipt.checkedRevision);
  if (request.event !== 'pull_request')
    return (
      receipt.checkedRevision === request.candidate &&
      receipt.checkedTree === request.integrationTree &&
      localTree === receipt.checkedTree
    );
  if (receipt.checkedTree !== request.integrationTree) return false;
  // The synthetic merge commit is not normally fetched into the delivery worktree.
  if (localTree === undefined) {
    const checkout = query(raw, [
      'gh',
      'api',
      `repos/${request.repository}/git/commits/${receipt.checkedRevision}`,
    ]);
    if (
      checkout.sha !== receipt.checkedRevision ||
      object(checkout.tree).sha !== receipt.checkedTree ||
      !Array.isArray(checkout.parents)
    )
      return false;
    return (
      checkout.parents.length === 2 &&
      object(checkout.parents[0]).sha === request.base &&
      object(checkout.parents[1]).sha === request.candidate
    );
  }
  const parents = git.parents(receipt.checkedRevision);
  return (
    localTree === receipt.checkedTree &&
    parents?.length === 2 &&
    parents[0] === request.base &&
    parents[1] === request.candidate
  );
}

function completedJobs(
  raw: RawCommandTransport,
  request: CiEvidenceRequest,
  runId: number,
  attempt: number,
  current: GitHubObject[],
): GitHubObject[] {
  if (attempt === 1) return current;
  const currentNames = new Set(current.map((job) => text(job.name)));
  const inherited = new Map<string, GitHubObject>();
  for (const job of pages(
    raw,
    request.repository,
    `actions/runs/${runId}/jobs?filter=all`,
    'jobs',
  )) {
    const name = text(job.name);
    const jobAttempt = integer(job.run_attempt);
    if (
      job.run_id !== runId ||
      job.head_sha !== request.candidate ||
      jobAttempt === undefined ||
      jobAttempt < 1 ||
      jobAttempt > attempt ||
      name === ''
    )
      throw new CiEvidenceError('authenticated CI job history has invalid run identity');
    if (currentNames.has(name)) continue;
    if (jobAttempt === attempt)
      throw new CiEvidenceError('authenticated CI job history disagrees with the current attempt');
    const previousAttempt = integer(inherited.get(name)?.run_attempt) ?? 0;
    if (jobAttempt === previousAttempt)
      throw new CiEvidenceError('authenticated CI job history contains duplicate jobs');
    if (jobAttempt > previousAttempt) inherited.set(name, job);
  }
  return [...current, ...inherited.values()];
}

/**
 * The failed jobs of a failed attempt, or nothing when the jobs cannot be read, a job is unfinished
 * or ended in an unrecognised way, or no job failed: a run whose failure is unexplained is never
 * covered. A cancelled job is unread, not discarded evidence: it is named in `unreadJobs` beside
 * the failed jobs, and `sharedFailureProblem` refuses to cover a run that has any.
 */
function failedJobsOf(
  raw: RawCommandTransport,
  request: CiEvidenceRequest,
  runId: number,
  attempt: number,
): { failedJobs?: string[]; unreadJobs?: string[] } {
  try {
    const current = pages(
      raw,
      request.repository,
      `actions/runs/${runId}/attempts/${attempt}/jobs`,
      'jobs',
    );
    const records = completedJobs(raw, request, runId, attempt, current);
    const failed = records.filter((job) => ['failure', 'timed_out'].includes(text(job.conclusion)));
    const unread = records.filter((job) => text(job.conclusion) === 'cancelled');
    const settled = records.every(
      (job) =>
        text(job.status) === 'completed' &&
        ['failure', 'timed_out', 'success', 'skipped', 'cancelled'].includes(text(job.conclusion)),
    );
    if (!settled || failed.length === 0) return {};
    return {
      failedJobs: failed.map((job) => text(job.name)).toSorted(),
      ...(unread.length === 0
        ? {}
        : { unreadJobs: unread.map((job) => text(job.name)).toSorted() }),
    };
  } catch (error) {
    if (error instanceof GitHubRateLimitError) throw error;
    return {};
  }
}

/**
 * Authenticated `gh` implementation for the durable CI evidence provider. A run becomes usable
 * only after its attempt-scoped receipt artifact binds the requested identity to local Git data.
 */
export function createGitHubCiEvidenceProvider(
  options: GitHubCiEvidenceProviderOptions,
): CiEvidenceProvider {
  const raw = rateLimitedRaw(options.raw ?? defaultRaw());
  const git = options.git ?? defaultGit(options.cwd ?? process.cwd());
  const transport = createGitHubEvidenceTransport(options.repository, raw, options.cwd);
  const dispatchRef = options.dispatchRef;
  let preparedKey: string | undefined;
  const findRuns = async (
    request: CiEvidenceRequest,
    discovered?: GitHubObject,
  ): Promise<CiEvidenceObservation[]> => {
    if (request.repository !== options.repository)
      throw new CiEvidenceError('CI evidence request repository differs from provider');
    const candidates = (
      discovered === undefined
        ? pages(
            raw,
            request.repository,
            `actions/workflows/${workflowFile(request.workflowPath)}/runs?event=${encodeURIComponent(request.event)}&head_sha=${request.candidate}`,
            'workflow_runs',
          )
        : [discovered]
    ).filter(
      (run) =>
        text(run.event) === request.event &&
        text(run.head_sha) === request.candidate &&
        text(run.path) === request.workflowPath &&
        (request.event === 'workflow_dispatch'
          ? text(run.display_title) === `P07 ${request.requestKey}` &&
            (text(run.name) === request.workflow || text(run.name) === text(run.display_title))
          : text(run.name) === request.workflow),
    );
    const observations: CiEvidenceObservation[] = [];
    for (const run of candidates) {
      const id = integer(run.id);
      const attempt = integer(run.run_attempt);
      if (id === undefined || id < 1 || attempt === undefined || attempt < 1)
        throw new CiEvidenceError('authenticated CI run has invalid identity');
      const runDetail = transport.run(id);
      if (
        runDetail.repository !== request.repository ||
        runDetail.revision !== request.candidate ||
        runDetail.workflow !== request.workflow ||
        runDetail.workflowPath !== request.workflowPath ||
        runDetail.event !== request.event ||
        runDetail.attempt !== attempt
      )
        throw new CiEvidenceError('authenticated CI run details changed during collection');
      if (runDetail.status !== 'completed' || runDetail.conclusion !== 'success') {
        // Only a successful PR receipt can establish which base this run actually checked.
        if (request.event === 'pull_request') continue;
        observations.push(
          runDetail.status !== 'completed'
            ? { state: 'pending', id, attempt }
            : runDetail.conclusion === 'cancelled'
              ? { state: 'canceled', id, attempt }
              : { state: 'failed', id, attempt, ...failedJobsOf(raw, request, id, attempt) },
        );
        continue;
      }
      const metadata = transport.artifact(id, `ci-evidence-receipt-${attempt}`);
      if (!metadata.present || metadata.expired || metadata.id === undefined)
        throw new CiEvidenceError('authenticated CI run has no usable receipt artifact');
      if (
        metadata.sizeBytes === undefined ||
        metadata.sizeBytes < 1 ||
        metadata.sizeBytes > MAX_RECEIPT_BYTES
      )
        throw new CiEvidenceError('authenticated CI receipt exceeds its declared size bound');
      const archive = transport.downloadArtifact?.(metadata.id);
      if (archive === undefined) throw new CiEvidenceError('CI receipt download is unavailable');
      const receipt = readReceipt(archive, metadata.digest);
      if (
        request.event === 'pull_request' &&
        (receipt.base !== request.base ||
          receipt.workflowRevision !== request.workflowRevision ||
          receipt.planDigest !== request.verificationPlanDigest ||
          Object.values(receipt.jobs).some((status) => status !== 'success'))
      )
        continue;
      if (
        receipt.repository !== request.repository ||
        receipt.event !== request.event ||
        receipt.workflowPath !== request.workflowPath ||
        receipt.workflowRevision !== request.workflowRevision ||
        (request.event === 'workflow_dispatch'
          ? receipt.requestKey !== request.requestKey
          : receipt.requestKey !== '') ||
        receipt.planDigest !== request.verificationPlanDigest ||
        receipt.base !== request.base ||
        receipt.candidate !== request.candidate ||
        receipt.runId !== id ||
        receipt.attempt !== attempt ||
        !bindsCheckout(request, receipt, git, raw)
      )
        throw new CiEvidenceError('authenticated CI receipt does not bind the requested candidate');
      const currentJobs = pages(
        raw,
        request.repository,
        `actions/runs/${id}/attempts/${attempt}/jobs`,
        'jobs',
      );
      const aggregate = currentJobs.filter((job) => text(job.name) === 'Evidence aggregate');
      if (
        aggregate.length !== 1 ||
        text(aggregate[0]?.status) !== 'completed' ||
        text(aggregate[0]?.conclusion) !== 'success'
      )
        throw new CiEvidenceError(
          'authenticated CI Evidence aggregate did not complete successfully',
        );
      const jobRecords = completedJobs(raw, request, id, attempt, currentJobs);
      const jobs = jobRecords.map((job) => text(job.name)).filter(Boolean);
      if (jobs.length === 0 || new Set(jobs).size !== jobs.length)
        throw new CiEvidenceError('authenticated CI run has invalid job inventory');
      // Manual Main is delivery evidence. The full visual capture and the nightly-only suites are
      // scheduled evidence, so a dispatch skips them and its receipt records them as not applicable.
      const dispatchedMain =
        request.event === 'workflow_dispatch' &&
        request.workflowPath === '.github/workflows/main.yml';
      const skipped = dispatchedMain
        ? new Set(
            Object.entries(SKIPPABLE_DISPATCH_JOBS)
              .filter(([key]) => receipt.jobs[key] === 'not-applicable')
              .map(([, name]) => name),
          )
        : new Set<string>();
      if (
        jobRecords.some((job) => {
          const expected = skipped.has(text(job.name)) ? 'skipped' : 'success';
          return text(job.status) !== 'completed' || text(job.conclusion) !== expected;
        })
      )
        throw new CiEvidenceError(
          'authenticated CI run contains a required job without a successful conclusion',
        );
      if (
        Object.entries(receipt.jobs).some(
          ([key, status]) =>
            status !== 'success' &&
            !(
              dispatchedMain &&
              status === 'not-applicable' &&
              Object.hasOwn(SKIPPABLE_DISPATCH_JOBS, key)
            ),
        )
      )
        throw new CiEvidenceError('CI receipt declares a required job not successful');
      const evidenceRun: CiEvidenceRun = {
        id,
        repository: request.repository,
        head: request.candidate,
        base: request.base,
        integrationTree: receipt.checkedTree,
        event: request.event,
        workflow: request.workflow,
        workflowPath: request.workflowPath,
        workflowRevision: receipt.workflowRevision,
        verificationPlanDigest: receipt.planDigest,
        requestKey: request.requestKey,
        receiptRequestKey: receipt.requestKey,
        checkedRevision: receipt.checkedRevision,
        checkedTree: receipt.checkedTree,
        receiptJobs: receipt.jobs,
        ...(receipt.reports === undefined ? {} : { receiptReports: receipt.reports }),
        ...(receipt.testFiles === undefined ? {} : { receiptTestFiles: receipt.testFiles }),
        attempt,
        jobs: jobRecords
          .filter((job) => text(job.conclusion) === 'success')
          .map((job) => text(job.name)),
      };
      observations.push(evidenceRun);
    }
    return observations;
  };
  return {
    findRuns,
    async findAutomaticPullRequestRuns(
      request: AutomaticPullRequestEvidenceRequest,
    ): Promise<CiEvidenceObservation[]> {
      if (request.repository !== options.repository)
        throw new CiEvidenceError('CI evidence request repository differs from provider');
      const candidates = pages(
        raw,
        request.repository,
        `actions/workflows/${workflowFile(request.workflowPath)}/runs?event=pull_request&head_sha=${request.candidate}`,
        'workflow_runs',
      ).filter(
        (run) =>
          text(run.event) === 'pull_request' &&
          text(run.head_sha) === request.candidate &&
          text(run.path) === request.workflowPath &&
          text(run.name) === request.workflow,
      );
      const runs = new Map<number, CiEvidenceObservation>();
      for (const candidate of candidates) {
        const id = integer(candidate.id);
        const attempt = integer(candidate.run_attempt);
        if (id === undefined || id < 1 || attempt === undefined || attempt < 1)
          throw new CiEvidenceError('authenticated CI run has invalid identity');
        // The workflow listing is fresh on every call. Avoid caching a queued run's details.
        if (
          ['queued', 'in_progress', 'pending', 'requested', 'waiting'].includes(
            text(candidate.status),
          )
        ) {
          const metadata = pullRequestIdentity(candidate);
          if (
            metadata === undefined ||
            (metadata.head === request.candidate && metadata.base === request.base)
          )
            runs.set(id, { state: 'pending', id, attempt });
          continue;
        }
        const detail = transport.run(id);
        if (
          detail.repository !== request.repository ||
          detail.revision !== request.candidate ||
          detail.workflow !== request.workflow ||
          detail.workflowPath !== request.workflowPath ||
          detail.event !== 'pull_request' ||
          detail.attempt !== attempt ||
          detail.status !== 'completed' ||
          detail.conclusion !== 'success'
        )
          continue;
        const metadata = transport.artifact(id, `ci-evidence-receipt-${attempt}`);
        if (
          !metadata.present ||
          metadata.expired ||
          metadata.id === undefined ||
          metadata.sizeBytes === undefined ||
          metadata.sizeBytes < 1 ||
          metadata.sizeBytes > MAX_RECEIPT_BYTES
        )
          continue;
        const archive = transport.downloadArtifact?.(metadata.id);
        if (archive === undefined) continue;
        let receipt: Receipt;
        try {
          receipt = readReceipt(archive, metadata.digest);
        } catch {
          continue;
        }
        const identityInput = {
          repository: request.repository,
          resource: request.resource,
          base: request.base,
          candidate: request.candidate,
          integrationTree: request.integrationTree,
          verificationPlanDigest: receipt.planDigest,
          workflow: request.workflow,
          workflowPath: request.workflowPath,
          workflowRevision: receipt.workflowRevision,
          event: 'pull_request' as const,
        };
        const identity = { ...identityInput, requestKey: ciEvidenceRequestKey(identityInput) };
        if (
          receipt.repository !== request.repository ||
          receipt.event !== 'pull_request' ||
          receipt.workflowPath !== request.workflowPath ||
          receipt.requestKey !== '' ||
          receipt.base !== request.base ||
          receipt.candidate !== request.candidate ||
          receipt.runId !== id ||
          receipt.attempt !== attempt ||
          !bindsCheckout(identity, receipt, git, raw)
        )
          continue;
        try {
          for (const observed of await findRuns(identity, candidate)) {
            if (!('state' in observed)) runs.set(observed.id, observed);
          }
        } catch (error) {
          if (!(error instanceof CiEvidenceError)) throw error;
          // An unusable receipt for this head does not invalidate a different run.
        }
      }
      return [...runs.values()];
    },
    async preflight(request) {
      if (dispatchRef === undefined)
        throw new CiEvidenceError('CI evidence dispatch requires a named branch');
      (options.preflight ?? candidatePreflight)({
        root: options.cwd ?? process.cwd(),
        base: request.base,
        head: request.candidate,
        branch: dispatchRef,
        repository: request.repository,
        request: request.requestKey,
      });
      preparedKey = request.requestKey;
    },
    async dispatch(request) {
      /** The checks that end before the send, so a failure among them sent nothing. */
      const publishedRef = (): string => {
        if (preparedKey !== request.requestKey)
          throw new CiEvidenceError('CI evidence dispatch requires a fresh candidate preflight');
        preparedKey = undefined;
        if (dispatchRef === undefined || !/^[A-Za-z0-9._/-]+$/.test(dispatchRef))
          throw new CiEvidenceError('CI evidence dispatch requires a named branch');
        const reference = query(raw, [
          'gh',
          'api',
          `repos/${request.repository}/git/ref/heads/${encodeURIComponent(dispatchRef)}`,
        ]);
        const published = object(reference.object).sha;
        if (!sha(published) || published !== request.candidate)
          throw new CiEvidenceError(
            'CI evidence dispatch ref does not publish the requested candidate',
          );
        return dispatchRef;
      };
      let ref: string;
      try {
        ref = publishedRef();
      } catch (error) {
        throw new CiDispatchNotSentError(error);
      }
      const result: RawCommandResponse = raw.run([
        'gh',
        'workflow',
        'run',
        workflowFile(request.workflowPath),
        '--repo',
        request.repository,
        '--ref',
        ref,
        '-f',
        `verification_request=${request.requestKey}`,
        '-f',
        `verification_plan=${request.verificationPlanDigest}`,
        '-f',
        `verification_base=${request.base}`,
        '-f',
        `chef_candidate=${request.candidate}`,
      ]);
      if (result.exitCode !== 0) throw new CiEvidenceError('CI evidence dispatch failed');
    },
  };
}
