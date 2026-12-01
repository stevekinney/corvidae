import { createHash } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { isAbsolute, join, resolve } from 'node:path';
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
}

interface PreflightRun {
  display_title: string;
  head_sha: string;
  head_branch: string;
  event: string;
  status: string;
  conclusion: string | null;
}

/** Dispatch or reuse a credential-free preflight from the trusted default branch. */
export function candidatePreflight(input: Candidate): void {
  const runner = input.runner ?? defaultRunner;
  // Before any remote read or dispatch (COR-2939): a store that stalls local object reads would
  // stall the candidate's checks as well, so it stops the preflight; one whose reads return is
  // reported through `warn`. Only macOS produces on-demand objects, so elsewhere nothing runs.
  const onDemand = onDemandObjectReport({ runner, root: input.root, platform: input.platform });
  if (onDemand?.blocked === true)
    throw new UsageError(`preflight stopped for candidate ${input.head}: ${onDemand.message}`);
  if (onDemand !== undefined) input.warn?.(onDemand.message);
  const call = (command: string[]): string => {
    const result = runner(command, {
      cwd: input.root,
      timeoutMilliseconds: PREFLIGHT_DEADLINE_MILLISECONDS,
    });
    if (result.timedOut === true)
      throw new UsageError(
        `preflight failed: ${command.join(' ')} timed out after ${PREFLIGHT_DEADLINE_MILLISECONDS} ms for candidate ${input.head}: the remote did not answer; nothing was dispatched, so retry once connectivity returns.`,
      );
    if (result.code !== 0)
      throw new UsageError(`preflight failed: ${command.join(' ')}\n${result.stderr}`);
    return result.stdout.trim();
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
  const workflow = `.github/workflows/chef-candidate-preflight.yml`;
  const blob = (revision: string): string => {
    const result = JSON.parse(
      call(['gh', 'api', `repos/${input.repository}/contents/${workflow}?ref=${revision}`]),
    ) as { sha?: string };
    return result.sha ?? '';
  };
  const currentBlob = blob(currentHead);
  if (!/^[0-9a-f]{40}$/.test(currentBlob))
    throw new UsageError('preflight workflow is unavailable on the default branch.');
  const binding = createHash('sha256')
    .update([input.repository, input.head, base, input.request, currentBlob].join(':'))
    .digest('hex');
  const listed = JSON.parse(
    call([
      'gh',
      'api',
      '--paginate',
      '--slurp',
      `repos/${input.repository}/actions/workflows/chef-candidate-preflight.yml/runs?per_page=100`,
    ]),
  ) as { total_count: number; workflow_runs: PreflightRun[] }[];
  if (
    !Array.isArray(listed) ||
    listed.length === 0 ||
    listed.some((page) => !Array.isArray(page.workflow_runs)) ||
    listed.flatMap((page) => page.workflow_runs).length !== listed[0]?.total_count
  )
    throw new UsageError('preflight run inventory is incomplete.');
  const matches = listed
    .flatMap((page) => page.workflow_runs)
    .filter(
      (run) =>
        run.display_title === `Chef preflight ${binding}` &&
        run.head_branch === info.default_branch &&
        run.event === 'workflow_dispatch',
    );
  if (matches.length > 1) throw new UsageError('preflight run identity is ambiguous.');
  const match = matches[0];
  if (match !== undefined) {
    if (!/^[0-9a-f]{40}$/.test(match.head_sha) || blob(match.head_sha) !== currentBlob)
      throw new UsageError('preflight workflow revision does not match the trusted workflow.');
    if (match.head_sha !== currentHead) {
      const relation = JSON.parse(
        call(['gh', 'api', `repos/${input.repository}/compare/${match.head_sha}...${currentHead}`]),
      ) as { merge_base_commit?: { sha?: string } };
      if (relation.merge_base_commit?.sha !== match.head_sha)
        throw new UsageError('preflight workflow revision is not on the default branch.');
    }
    if (match.status !== 'completed')
      throw new UsageError('candidate preflight is pending; retry after it finishes.');
    if (match.conclusion !== 'success')
      throw new UsageError(`candidate preflight did not pass: ${match.conclusion ?? 'unknown'}.`);
    published();
    return;
  }
  const marker = join(attempts, binding);
  if (existsSync(marker))
    throw new UsageError(
      'candidate preflight dispatch is pending or unresolved; check GitHub before retrying.',
    );
  try {
    mkdirSync(marker);
  } catch {
    throw new UsageError('candidate preflight dispatch is already reserved.');
  }
  call([
    'gh',
    'workflow',
    'run',
    'chef-candidate-preflight.yml',
    '--repo',
    input.repository,
    '--ref',
    info.default_branch,
    '-f',
    `candidate=${input.head}`,
    '-f',
    `base=${base}`,
    '-f',
    `request=${input.request}`,
    '-f',
    `binding=${binding}`,
  ]);
  throw new UsageError('candidate preflight dispatched; retry after it finishes.');
}
