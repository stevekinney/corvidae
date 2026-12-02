import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FIXTURE_RASTERIZATION_FLAG } from '../../testing/browser-fixtures/scripts/historical-capture.ts';
import { defaultRunner, type Runner } from './process-runner.ts';

type ScheduledRun = {
  id: number;
  run_attempt: number;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string;
};

const commit = /^[0-9a-f]{40}$/;

/** Reads the default branch's newest schedule and ties its visual receipt to the release source. */
export function verifyVisualNightly(
  repository: string,
  source: string,
  runner: Runner = defaultRunner,
  read: (path: string, encoding: 'utf8') => string = readFileSync,
): string {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repository) || !commit.test(source)) {
    throw new Error('Expected a repository and exact release source SHA.');
  }
  const api = (path: string) => {
    const result = runner(['gh', 'api', `repos/${repository}${path}`]);
    if (result.code !== 0) throw new Error(`GitHub could not read ${path}`);
    return JSON.parse(result.stdout);
  };
  const { default_branch: branch } = api('') as { default_branch?: unknown };
  if (typeof branch !== 'string' || !branch) throw new Error('Missing default branch');
  const scheduled = () => {
    const { workflow_runs: runs } = api(
      `/actions/workflows/main.yml/runs?branch=${encodeURIComponent(branch)}&event=schedule&per_page=1`,
    ) as { workflow_runs?: ScheduledRun[] };
    const run = runs?.[0];
    if (
      !run ||
      run.event !== 'schedule' ||
      run.head_branch !== branch ||
      !Number.isSafeInteger(run.id) ||
      run.id < 1 ||
      !Number.isSafeInteger(run.run_attempt) ||
      run.run_attempt < 1 ||
      !commit.test(run.head_sha)
    )
      throw new Error('Missing scheduled main.yml run');
    if (run.status !== 'completed' || run.conclusion !== 'success')
      throw new Error(`Scheduled run ${run.id} is ${run.status} (${run.conclusion})`);
    return run;
  };
  const run = scheduled();
  const { jobs } = api(`/actions/runs/${run.id}/attempts/${run.run_attempt}/jobs?per_page=100`) as {
    jobs?: { name: string; status: string; conclusion: string }[];
  };
  const visual = jobs?.filter(({ name }) => name === 'Visual fixture nightly / Merge');
  if (
    visual?.length !== 1 ||
    visual[0]?.status !== 'completed' ||
    visual[0].conclusion !== 'success'
  )
    throw new Error('Missing passing Visual fixture nightly job');

  const { status, merge_base_commit: mergeBase } = api(`/compare/${run.head_sha}...${source}`) as {
    status?: string;
    merge_base_commit?: { sha?: string };
  };
  if ((status !== 'ahead' && status !== 'identical') || mergeBase?.sha !== run.head_sha)
    throw new Error('Scheduled head is not an ancestor of the release source');

  const directory = mkdtempSync(join(tmpdir(), 'visual-nightly-release-'));
  try {
    const downloaded = runner([
      'gh',
      'run',
      'download',
      String(run.id),
      '--repo',
      repository,
      '--dir',
      directory,
      '--name',
      `visual-fixture-nightly-${run.head_sha}-${run.run_attempt}`,
    ]);
    if (downloaded.code !== 0) throw new Error('Missing full visual nightly artifact');
    const receipt = JSON.parse(read(join(directory, 'run.json'), 'utf8')) as {
      sha?: string;
      exitCode?: number;
      requestedScope?: string;
      componentScope?: string;
      shards?: number;
      imageCount?: number;
      chromiumRasterizationFlag?: string;
    };
    if (
      !receipt ||
      receipt.sha !== run.head_sha ||
      receipt.exitCode !== 0 ||
      receipt.chromiumRasterizationFlag !== FIXTURE_RASTERIZATION_FLAG ||
      receipt.requestedScope !== 'all' ||
      receipt.componentScope !== 'all' ||
      receipt.shards !== 6 ||
      !Number.isSafeInteger(receipt.imageCount) ||
      (receipt.imageCount ?? 0) < 1
    )
      throw new Error('Invalid exact-head full fixture receipt');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
  const latest = scheduled();
  if (
    latest.id !== run.id ||
    latest.run_attempt !== run.run_attempt ||
    latest.head_sha !== run.head_sha
  )
    throw new Error('Scheduled evidence changed during release verification');
  return `Visual fixture nightly run ${run.id} verified at ${run.head_sha} for ${source}`;
}

if (import.meta.main) {
  try {
    const [repository = '', source = ''] = Bun.argv.slice(2);
    process.stdout.write(`${verifyVisualNightly(repository, source)}\n`);
  } catch (error) {
    process.stderr.write(`Visual nightly release evidence: ${String(error)}\n`);
    process.exitCode = 1;
  }
}
