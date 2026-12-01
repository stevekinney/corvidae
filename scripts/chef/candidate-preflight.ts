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

export interface Candidate {
  root: string;
  base: string;
  head: string;
  branch: string;
  repository: string;
  request: string;
  runner?: Runner;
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
