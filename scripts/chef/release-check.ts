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
export function verifyReleaseCheck(
  repository: string,
  source: string,
  runner: Runner = defaultRunner,
): string {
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
  ) as { workflow_runs?: ReleaseRun[] };
  const latest = listing.workflow_runs?.[0];
  if (!latest || !Number.isSafeInteger(latest.id) || latest.id < 1) {
    throw new Error(
      `No release check for ${source}. Run release-check.yml on this commit before publishing.`,
    );
  }
  // Read the current attempt directly as the listing may still show an earlier attempt.
  const current = api(`runs/${latest.id}`) as ReleaseRun;
  for (const run of [latest, current]) {
    if (
      run.id !== latest.id ||
      run.path !== '.github/workflows/release-check.yml' ||
      run.event !== 'workflow_dispatch' ||
      run.head_sha !== source
    ) {
      throw new Error(`Release check ${latest.id} does not match ${source}.`);
    }
    if (run.status !== 'completed' || run.conclusion !== 'success') {
      throw new Error(
        `Release check ${run.id} for ${source} is ${run.status} (${run.conclusion}).`,
      );
    }
  }
  return `Release check ${current.id} succeeded for ${source}.`;
}

if (import.meta.main) {
  try {
    const [repository = '', source = ''] = Bun.argv.slice(2);
    process.stdout.write(`${verifyReleaseCheck(repository, source)}\n`);
  } catch (error) {
    process.stderr.write(`Refusing npm publication. ${String(error)}\n`);
    process.exitCode = 1;
  }
}
