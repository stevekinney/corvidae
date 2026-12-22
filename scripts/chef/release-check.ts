import { rootScriptEnvironment } from '../environment-configuration.ts';
import { defaultRunner, type Runner } from './process-runner.ts';

interface ReleaseRun {
  id: number;
  path: string;
  event: string;
  head_sha: string;
  status: string;
  conclusion: string | null;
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
  const api = (path: string): unknown => {
    const result = runner(['gh', 'api', `repos/${repository}/actions/${path}`]);
    if (result.code !== 0) throw new Error('Could not read the release check from GitHub.');
    return JSON.parse(result.stdout);
  };
  const listing = api(
    `workflows/release-check.yml/runs?head_sha=${source}&event=workflow_dispatch&per_page=1`,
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
    // The serial suite can take long enough to exhaust the job token's API quota at the default cadence.
    const result = runner([
      'gh',
      'run',
      'watch',
      String(current.id),
      '--repo',
      repository,
      '--interval',
      '30',
      '--exit-status',
    ]);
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
    const [repository = '', source = '', mode] = Bun.argv.slice(2);
    const result =
      mode === '--prepare'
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
