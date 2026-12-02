import { createHash } from 'node:crypto';
import { linkSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
import { rateLimitedRunner } from './github-rate-limit.ts';
import { defaultRunner, UsageError, type Runner } from './process-runner.ts';
import { REMOTE_GIT_DEADLINE_MILLISECONDS } from './remote-git.ts';

/**
 * How long one preflight command (a `gh api` read of the remote) may run before the preflight
 * fails (COR-2929): the same deadline every Chef network Git command runs under.
 */
export const PREFLIGHT_DEADLINE_MILLISECONDS = REMOTE_GIT_DEADLINE_MILLISECONDS;

/**
 * How long one local Git object read (a `rev-parse`, a `cat-file`, a `merge-tree`) may run before
 * the caller reports a blocked read instead of waiting (COR-2939): on macOS a loose object marked
 * `dataless` stalls its reader in `mmap` until the system hydrates it, with no network operation.
 */
export const OBJECT_READ_DEADLINE_MILLISECONDS = 60_000;

/** Where the recovery steps for a store that holds on-demand objects are written. */
export const ON_DEMAND_RECOVERY_DOCUMENT = '.agents/skills/chef/references/review-and-deliver.md';

/**
 * Says whether the Git common directory of the checkout at `root` holds on-demand objects, which
 * only macOS produces: a loose object file whose flags include `dataless`. Every worktree shares
 * that store, so one dataless object stalls reads in all of them. Returns the report to show before
 * a Chef run creates worktrees or verifies a candidate, or `undefined` when there is nothing to
 * report: another platform, an unreadable store, or no dataless object. The diagnostic is one
 * object read bounded by `OBJECT_READ_DEADLINE_MILLISECONDS`.
 */
export function onDemandObjectReport(options: {
  runner: Runner;
  root: string;
  platform?: NodeJS.Platform | undefined;
}): OnDemandObjectReport | undefined {
  if ((options.platform ?? process.platform) !== 'darwin') return undefined;
  const { runner, root } = options;
  const bounded = { cwd: root, timeoutMilliseconds: OBJECT_READ_DEADLINE_MILLISECONDS };
  const common = runner(['git', 'rev-parse', '--git-common-dir'], bounded);
  if (common.code !== 0 || common.stdout.trim() === '') return undefined;
  const commonPath = isAbsolute(common.stdout.trim())
    ? common.stdout.trim()
    : resolve(root, common.stdout.trim());
  const scan = runner(
    ['find', join(commonPath, 'objects'), '-type', 'f', '-flags', '+dataless', '-print', '-quit'],
    bounded,
  );
  const first = scan.stdout.trim().split('\n')[0] ?? '';
  // `find` prints only paths below the objects directory it was given; anything else is no match.
  const sample = first.startsWith(`${join(commonPath, 'objects')}/`) ? first : '';
  if (scan.timedOut !== true && (scan.code !== 0 || sample === '')) return undefined;
  const read = runner(['git', 'cat-file', '-e', 'HEAD^{commit}'], bounded);
  const blocked = read.timedOut === true || scan.timedOut === true;
  const diagnostic = blocked
    ? `did not return within ${OBJECT_READ_DEADLINE_MILLISECONDS} ms`
    : 'returned';
  return {
    blocked,
    message: `on-demand Git objects: ${commonPath} holds object files macOS has marked dataless${sample === '' ? ' (the scan itself timed out)' : ` (for example ${sample})`}, and a local object read ${diagnostic}. Recover into a separately hydrated clone; the steps are in ${ON_DEMAND_RECOVERY_DOCUMENT}.`,
  };
}

/** What `onDemandObjectReport` found: the report, and whether a local object read stalled. */
export interface OnDemandObjectReport {
  message: string;
  /** The diagnostic read (or the scan) did not return within `OBJECT_READ_DEADLINE_MILLISECONDS`. */
  blocked: boolean;
}

/**
 * Recovers a worktree's tracked work into a separately hydrated clone: clones `remote` into
 * `destination`, checks out a new `branch` at `base`, and applies the worktree's tracked changes
 * since `base` as one binary patch. Untracked files, `.env*`, `node_modules/` and every ignored
 * path stay behind, and no other worktree of the source repository is touched. Returns the clone's
 * `git status --porcelain` lines. Throws a `UsageError` naming the step that failed.
 */
export function recoverIntoHydratedClone(options: {
  runner: Runner;
  worktree: string;
  remote: string;
  base: string;
  branch: string;
  destination: string;
}): string[] {
  const { runner, worktree, remote, base, branch, destination } = options;
  const step = (command: string[], cwd: string | undefined, input?: string): string => {
    const result = runner(command, {
      ...(cwd === undefined ? {} : { cwd }),
      ...(input === undefined ? {} : { input }),
    });
    if (result.code !== 0)
      throw new UsageError(`recovery failed at ${command.slice(0, 3).join(' ')}: ${result.stderr}`);
    return result.stdout;
  };
  step(['git', 'clone', '--no-hardlinks', remote, destination], undefined);
  step(['git', 'checkout', '-b', branch, base], destination);
  const patch = step(['git', 'diff', '--binary', '--full-index', base, '--'], worktree);
  if (patch !== '') step(['git', 'apply', '--index', '--binary'], destination, patch);
  return step(['git', 'status', '--porcelain'], destination).split('\n').filter(Boolean);
}

export interface Candidate {
  root: string;
  base: string;
  head: string;
  branch: string;
  repository: string;
  request: string;
  runner?: Runner;
  /** The host platform for the on-demand object check; `process.platform` when absent. */
  platform?: NodeJS.Platform;
  /** Receives the on-demand object report when the store holds such objects but reads return. */
  warn?: (message: string) => void;
  /** The current time in epoch milliseconds; `Date.now` when absent. */
  now?: () => number;
}

const WORKFLOW_FILE = 'chef-candidate-preflight.yml';
const WORKFLOW_PATH = `.github/workflows/${WORKFLOW_FILE}`;
/** How far before the local reservation time a reconciliation lists, to absorb clock skew. */
const RESERVATION_SKEW_MILLISECONDS = 24 * 60 * 60 * 1000;

/** One preflight run as the GitHub runs API reports it. */
interface PreflightRun {
  id?: unknown;
  repository?: { full_name?: unknown };
  path?: unknown;
  display_title?: unknown;
  head_sha?: unknown;
  head_branch?: unknown;
  event?: unknown;
  status?: unknown;
  conclusion?: unknown;
}

/** Everything a recorded run ID was recorded for. */
interface PreflightIdentity {
  repository: string;
  workflow: string;
  request: string;
  candidate: string;
  base: string;
  /** The blob of the trusted workflow on the default branch. */
  workflowRevision: string;
}

const errorCode = (error: unknown): unknown => (error as { code?: unknown } | null)?.code;

/**
 * The run ID recorded for `identity`, or `undefined` when none was recorded. A record that cannot
 * be read or that names anything else is a refusal, never a reason to list or dispatch again.
 */
function readRecordedRun(path: string, identity: PreflightIdentity): number | undefined {
  const refuse = (reason: string): never => {
    throw new UsageError(
      `the recorded preflight run ${reason} (${path}): nothing was dispatched; check GitHub, then remove that directory only if no preflight is running.`,
    );
  };
  let saved: Record<string, unknown> | null;
  try {
    saved = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown> | null;
  } catch (error) {
    if (errorCode(error) === 'ENOENT') return undefined;
    return refuse('cannot be read');
  }
  for (const [field, value] of Object.entries(identity))
    if (saved?.[field] !== value) return refuse(`names another ${field}`);
  const runId = saved?.['runId'];
  return typeof runId === 'number' && Number.isSafeInteger(runId) && runId > 0
    ? runId
    : refuse('has no valid run ID');
}

/** Records `runId` once: a record another preparation wrote first is compared, never replaced. */
function recordRun(path: string, identity: PreflightIdentity, runId: number): void {
  const staged = `${path}.${crypto.randomUUID()}`;
  writeFileSync(staged, JSON.stringify({ version: 1, ...identity, runId }));
  try {
    linkSync(staged, path);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    if (readRecordedRun(path, identity) !== runId)
      throw new UsageError('preflight run identity is ambiguous: another run is already recorded.');
  } finally {
    rmSync(staged, { force: true });
  }
}

/** When the dispatch reservation at `marker` was made, or `undefined` when it does not say. */
function reservedAt(marker: string): number | undefined {
  try {
    const saved = JSON.parse(readFileSync(join(marker, 'reserved.json'), 'utf8')) as {
      reservedAt?: unknown;
    };
    return typeof saved.reservedAt === 'number' && Number.isFinite(saved.reservedAt)
      ? saved.reservedAt
      : undefined;
  } catch {
    return undefined;
  }
}

/** The one run URL of `repository` that `gh workflow run` printed, as its ID. */
function dispatchedRun(repository: string, printed: string): number | undefined {
  const prefix = `https://github.com/${repository}/actions/runs/`;
  const ids = new Set(
    printed
      .split(/\s+/)
      .filter((word) => word.startsWith(prefix))
      .map((word) => word.slice(prefix.length)),
  );
  const [id] = ids;
  return ids.size === 1 && id !== undefined && /^[1-9]\d*$/.test(id) ? Number(id) : undefined;
}

/**
 * Dispatch or reuse a credential-free preflight from the trusted default branch. The run's ID is
 * recorded beside the dispatch reservation once it is known, and a later entry verifies that run
 * alone (COR-3004). Throws a `UsageError` for anything it cannot verify and a
 * `GitHubRateLimitError` when GitHub limits a read; neither one dispatches.
 */
export function candidatePreflight(input: Candidate): void {
  const now = input.now ?? Date.now;
  const runner = rateLimitedRunner(input.runner ?? defaultRunner, now);
  // Before any remote read or dispatch (COR-2939): a store that stalls local object reads would
  // stall the candidate's checks as well, so it stops the preflight; one whose reads return is
  // reported through `warn`. Only macOS produces on-demand objects, so elsewhere nothing runs.
  const onDemand = onDemandObjectReport({
    runner,
    root: input.root,
    platform: input.platform,
  });
  if (onDemand?.blocked === true)
    throw new UsageError(`preflight stopped for candidate ${input.head}: ${onDemand.message}`);
  if (onDemand !== undefined) input.warn?.(onDemand.message);
  const attempt = (command: string[], afterTimeout: string) => {
    const result = runner(command, {
      cwd: input.root,
      timeoutMilliseconds: PREFLIGHT_DEADLINE_MILLISECONDS,
    });
    if (result.timedOut === true)
      throw new UsageError(
        `preflight failed: ${command.join(' ')} timed out after ${PREFLIGHT_DEADLINE_MILLISECONDS} ms for candidate ${input.head}: the remote did not answer; ${afterTimeout}`,
      );
    if (result.code !== 0)
      throw new UsageError(`preflight failed: ${command.join(' ')}\n${result.stderr}`);
    return result;
  };
  const call = (command: string[]): string =>
    attempt(command, 'nothing was dispatched, so retry once connectivity returns.').stdout.trim();
  const read = <T>(path: string): T => {
    const text = call(['gh', 'api', `repos/${input.repository}${path}`]);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new UsageError(`preflight failed: GitHub's answer for ${path} was not JSON.`);
    }
  };
  const published = (): void => {
    const remote = JSON.parse(
      call([
        'gh',
        'api',
        `repos/${input.repository}/git/ref/heads/${encodeURIComponent(input.branch)}`,
      ]),
    ) as { object?: { sha?: string } };
    if (remote.object?.sha !== input.head)
      throw new UsageError('preflight candidate no longer matches the published branch.');
  };
  published();
  const comparison = JSON.parse(
    call(['gh', 'api', `repos/${input.repository}/compare/${input.base}...${input.head}`]),
  ) as { merge_base_commit?: { sha?: string } };
  const base = comparison.merge_base_commit?.sha ?? '';
  const info = JSON.parse(call(['gh', 'api', `repos/${input.repository}`])) as {
    default_branch?: string;
  };
  if (!info.default_branch || !/^[\w./-]+$/.test(info.default_branch))
    throw new UsageError('preflight cannot identify the default branch.');
  const trusted = JSON.parse(
    call([
      'gh',
      'api',
      `repos/${input.repository}/git/ref/heads/${encodeURIComponent(info.default_branch)}`,
    ]),
  ) as { object?: { sha?: string } };
  const currentHead = trusted.object?.sha ?? '';
  if (
    ![base, input.head, currentHead].every((sha) => /^[0-9a-f]{40}$/.test(sha)) ||
    !/^[0-9a-f]{64}$/.test(input.request)
  )
    throw new UsageError('preflight identity is invalid.');
  const common = call(['git', 'rev-parse', '--git-common-dir']);
  const commonPath = isAbsolute(common) ? common : resolve(input.root, common);
  const attempts = join(commonPath, 'chef-candidate-preflights');
  mkdirSync(attempts, { recursive: true });
  const defaultBranch = info.default_branch;
  const blob = (revision: string): string =>
    read<{ sha?: string }>(`/contents/${WORKFLOW_PATH}?ref=${revision}`).sha ?? '';
  const currentBlob = blob(currentHead);
  if (!/^[0-9a-f]{40}$/.test(currentBlob))
    throw new UsageError('preflight workflow is unavailable on the default branch.');
  const binding = createHash('sha256')
    .update([input.repository, input.head, base, input.request, currentBlob].join(':'))
    .digest('hex');
  const title = `Chef preflight ${binding}`;
  const identity: PreflightIdentity = {
    repository: input.repository,
    workflow: WORKFLOW_PATH,
    request: input.request,
    candidate: input.head,
    base,
    workflowRevision: currentBlob,
  };
  const marker = join(attempts, binding);
  const record = join(marker, 'run.json');

  /** `run`'s ID, when it is this binding's preflight on the trusted workflow; else a refusal. */
  const verify = (run: PreflightRun): number => {
    const { id, head_sha: revision } = run;
    const mismatched = (
      [
        ['ID', typeof id === 'number' && Number.isSafeInteger(id) && id > 0],
        ['repository', run.repository?.full_name === input.repository],
        ['workflow', run.path === WORKFLOW_PATH],
        ['binding', run.display_title === title],
        ['branch', run.head_branch === defaultBranch],
        ['event', run.event === 'workflow_dispatch'],
      ] as const
    ).find(([, matches]) => !matches);
    if (mismatched !== undefined)
      throw new UsageError(`preflight run does not match this binding: wrong ${mismatched[0]}.`);
    if (
      typeof revision !== 'string' ||
      !/^[0-9a-f]{40}$/.test(revision) ||
      blob(revision) !== currentBlob
    )
      throw new UsageError('preflight workflow revision does not match the trusted workflow.');
    if (revision !== currentHead) {
      const relation = read<{ merge_base_commit?: { sha?: string } }>(
        `/compare/${revision}...${currentHead}`,
      );
      if (relation.merge_base_commit?.sha !== revision)
        throw new UsageError('preflight workflow revision is not on the default branch.');
    }
    return id as number;
  };
  /** Returns only for a successful run of a candidate that is still published. */
  const conclude = (run: PreflightRun): void => {
    if (run.status !== 'completed')
      throw new UsageError('candidate preflight is pending; retry after it finishes.');
    if (run.conclusion !== 'success')
      throw new UsageError(`candidate preflight did not pass: ${String(run.conclusion)}.`);
    published();
  };

  // A recorded run is the only run this binding reads: no listing, and no second dispatch.
  const recorded = readRecordedRun(record, identity);
  if (recorded !== undefined) {
    const run = read<PreflightRun>(`/actions/runs/${recorded}`);
    if (verify(run) !== recorded)
      throw new UsageError('preflight run does not match this binding: wrong ID.');
    conclude(run);
    return;
  }

  // Reconcile before any dispatch. After a reservation, only runs created since then are listed:
  // an earlier one would have been found before the reservation was made.
  const reserved = reservedAt(marker);
  const since =
    reserved === undefined
      ? ''
      : `&created=${encodeURIComponent(`>=${new Date(reserved - RESERVATION_SKEW_MILLISECONDS).toISOString()}`)}`;
  const listed: PreflightRun[] = [];
  let expected: number | undefined;
  for (let page = 1; expected === undefined || listed.length < expected; page += 1) {
    const response = read<{ total_count?: unknown; workflow_runs?: unknown }>(
      `/actions/workflows/${WORKFLOW_FILE}/runs?per_page=100&page=${page}${since}`,
    );
    const { total_count: total, workflow_runs: runs } = response;
    expected ??= typeof total === 'number' ? total : undefined;
    if (
      expected === undefined ||
      total !== expected ||
      !Array.isArray(runs) ||
      listed.length + runs.length > expected ||
      (runs.length === 0 && listed.length < expected)
    )
      throw new UsageError('preflight run inventory is incomplete.');
    listed.push(...(runs as PreflightRun[]));
  }
  const matches = listed.filter(
    (run) =>
      run.display_title === title &&
      run.head_branch === defaultBranch &&
      run.event === 'workflow_dispatch',
  );
  if (matches.length > 1) throw new UsageError('preflight run identity is ambiguous.');
  const match = matches[0];
  if (match !== undefined) {
    const id = verify(match);
    mkdirSync(marker, { recursive: true });
    recordRun(record, identity, id);
    conclude(match);
    return;
  }

  // Nothing here can tell a dispatch GitHub never received from one it has not listed yet, so a
  // person decides, and the message says how.
  const unresolved = `candidate preflight dispatch is pending or unresolved; check GitHub for a run named "${title}" on ${defaultBranch} before retrying. If none is listed a few minutes after the dispatch and no other preparation is running, the reservation matches no run: remove the directory ${marker} and run this again.`;
  try {
    // The one reservation of this binding: a concurrent or restarted preparation fails here.
    mkdirSync(marker);
  } catch (error) {
    if (errorCode(error) !== 'EEXIST') throw error;
    throw new UsageError(unresolved);
  }
  writeFileSync(join(marker, 'reserved.json'), JSON.stringify({ reservedAt: now() }));
  const dispatch = attempt(
    [
      'gh',
      'workflow',
      'run',
      WORKFLOW_FILE,
      '--repo',
      input.repository,
      '--ref',
      defaultBranch,
      '-f',
      `candidate=${input.head}`,
      '-f',
      `base=${base}`,
      '-f',
      `request=${input.request}`,
      '-f',
      `binding=${binding}`,
    ],
    'the dispatch may have been sent; running this again looks for its run before anything else is sent.',
  );
  const id = dispatchedRun(input.repository, `${dispatch.stdout}\n${dispatch.stderr}`);
  if (id !== undefined) recordRun(record, identity, id);
  throw new UsageError('candidate preflight dispatched; retry after it finishes.');
}
