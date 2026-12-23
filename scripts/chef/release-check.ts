import { rootScriptEnvironment } from '../environment-configuration.ts';
import { defaultRunner, type Runner } from './process-runner.ts';

interface ReleaseRun {
  id: number;
  path: string;
  event: string;
  head_sha: string;
  head_branch: string;
  status: string;
  conclusion: string | null;
}

function releaseApi(repository: string, runner: Runner) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository)) throw new Error('Invalid repository.');
  return (path: string): unknown => {
    const result = runner(['gh', 'api', `repos/${repository}/actions/${path}`]);
    if (result.code !== 0) throw new Error('Could not read the release check from GitHub.');
    return JSON.parse(result.stdout);
  };
}

/** Order candidates by main history, never by the time a workflow finished. */
export function selectReleaseSource(
  repository: string,
  head: string,
  requested: string,
  runner: Runner = defaultRunner,
): string {
  if (!/^[0-9a-f]{40}$/.test(head)) throw new Error('Expected a full main SHA.');
  const history = runner(['git', 'rev-list', '--first-parent', head]);
  if (history.code !== 0) throw new Error('Cannot read main history.');
  const commits = history.stdout.trim().split('\n');
  if (requested && !commits.includes(requested)) throw new Error('Source must be on main.');
  let source = requested;
  if (!source) {
    const api = releaseApi(repository, runner);
    const latest = new Map<string, ReleaseRun>();
    for (let page = 1; ; page++) {
      const listing = api(
        `workflows/release-check.yml/runs?branch=main&event=workflow_dispatch&per_page=100&page=${page}`,
      ) as { total_count: number; workflow_runs: ReleaseRun[] };
      for (const run of listing.workflow_runs) {
        if (
          run.head_branch !== 'main' ||
          run.event !== 'workflow_dispatch' ||
          run.path !== '.github/workflows/release-check.yml'
        )
          throw new Error('Unexpected release check.');
        const prior = latest.get(run.head_sha);
        if (!prior || run.id > prior.id) latest.set(run.head_sha, run);
      }
      if (listing.workflow_runs.length < 100 || page * 100 >= listing.total_count) break;
    }
    source =
      commits.find((sha) => {
        const run = latest.get(sha);
        return run?.status === 'completed' && run.conclusion === 'success';
      }) ?? '';
    if (!source) throw new Error('No green release check on main.');
  }
  verifyReleaseCheck(repository, source, runner);
  return source;
}

/** A rerun can invalidate a previous success. Ask for the latest dispatch without filtering on status. */
function releaseAttempts(
  repository: string,
  source: string,
  runner: Runner,
): [ReleaseRun, ReleaseRun] | undefined {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !/^[0-9a-f]{40}$/.test(source)) {
    throw new Error('Expected a repository and full release commit SHA.');
  }
  const api = releaseApi(repository, runner);
  const listing = api(
    `workflows/release-check.yml/runs?branch=main&head_sha=${source}&event=workflow_dispatch&per_page=1`,
  ) as { total_count?: number; workflow_runs?: ReleaseRun[] };
  if (!Array.isArray(listing?.workflow_runs)) throw new Error('Invalid release check listing.');
  if (listing.workflow_runs.length === 0) {
    if (listing.total_count !== 0) throw new Error('Incomplete release check listing.');
    return undefined;
  }
  const latest = listing.workflow_runs[0];
  if (!latest || !Number.isSafeInteger(latest.id) || latest.id < 1) {
    throw new Error('Invalid release check id.');
  }
  // Read the current attempt directly as the listing may still show an earlier attempt.
  const current = api(`runs/${latest.id}`) as ReleaseRun;
  for (const run of [latest, current]) {
    if (
      run?.id !== latest.id ||
      run.path !== '.github/workflows/release-check.yml' ||
      run.event !== 'workflow_dispatch' ||
      run.head_branch !== 'main' ||
      run.head_sha !== source
    ) {
      throw new Error(`Release check ${latest.id} does not match ${source}.`);
    }
  }
  return [latest, current];
}

function requireSuccess(attempts: ReleaseRun[]): void {
  for (const run of attempts) {
    if (run.status !== 'completed' || run.conclusion !== 'success') {
      throw new Error(
        `Release check ${run.id} for ${run.head_sha} is ${run.status} (${run.conclusion}).`,
      );
    }
  }
}

/** Only a confirmed empty listing starts the serial suite in the caller's workflow. */
export function prepareReleaseCheck(
  repository: string,
  source: string,
  runner: Runner = defaultRunner,
): 'inline' | 'standalone' {
  const attempts = releaseAttempts(repository, source, runner);
  if (!attempts) return 'inline';
  const [, current] = attempts;
  if (['queued', 'in_progress', 'waiting', 'pending', 'requested'].includes(current.status)) {
    const result = runner(['bun', 'scripts/chef/wait-run.ts', String(current.id)], {
      env: { GH_REPO: repository },
    });
    if (result.code !== 0) throw new Error(`Could not confirm release check ${current.id}.`);
    verifyReleaseCheck(repository, source, runner);
  } else {
    requireSuccess(attempts);
  }
  return 'standalone';
}

/** The inline SHA is a successful dependency's output, never a dispatch input. */
export function verifyReleaseCheck(
  repository: string,
  source: string,
  runner: Runner = defaultRunner,
  inlineSource = '',
): string {
  const attempts = releaseAttempts(repository, source, runner);
  if (inlineSource && inlineSource !== source)
    throw new Error('Inline release check SHA mismatch.');
  if (!attempts) {
    if (inlineSource === source) return `Inline release check succeeded for ${source}.`;
    throw new Error(`No release check for ${source}.`);
  }
  requireSuccess(attempts);
  return `Release check ${attempts[1].id} succeeded for ${source}.`;
}

if (import.meta.main) {
  try {
    const [repository = '', source = '', mode, requested = ''] = Bun.argv.slice(2);
    const result =
      mode === '--select'
        ? selectReleaseSource(repository, source, requested)
        : mode === '--prepare'
          ? `mode=${prepareReleaseCheck(repository, source)}`
          : verifyReleaseCheck(
              repository,
              source,
              defaultRunner,
              rootScriptEnvironment()['INLINE_RELEASE_SHA'],
            );
    process.stdout.write(`${result}\n`);
  } catch (error) {
    process.stderr.write(`Refusing npm publication. ${String(error)}\n`);
    process.exitCode = 1;
  }
}
