import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { FIXTURE_RASTERIZATION_FLAG } from '../../components/examples/browser/fixture-support/scripts/historical-capture.ts';
import { latestNightly } from './nightly.ts';
import { defaultRunner, type Runner } from './process-runner.ts';

type NightlyAttempt = {
  id: number;
  run_attempt: number;
  event: string;
  head_branch: string;
  head_sha: string;
  status: string;
  conclusion: string;
};

const commit = /^[0-9a-f]{40}$/;

/**
 * Reads the default branch's newest nightly in any state, scheduled or dispatched, and ties its
 * visual receipt to the release source; it must have succeeded. A red scheduled run is repaired by
 * fixing forward and dispatching the nightly, not by waiting for the next schedule (owner decision,
 * 2026-12-02).
 */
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
  const nightly = () => {
    const verdict = latestNightly(runner, repository, branch, { includeUnsettled: true });
    const id = Number(verdict.run?.id);
    if (!Number.isSafeInteger(id) || id < 1)
      throw new Error(`Missing nightly main.yml run: ${verdict.problem ?? 'no run id'}`);
    const run = api(`/actions/runs/${id}`) as NightlyAttempt;
    if (
      run.id !== id ||
      (run.event !== 'schedule' && run.event !== 'workflow_dispatch') ||
      run.head_branch !== branch ||
      !Number.isSafeInteger(run.run_attempt) ||
      run.run_attempt < 1 ||
      !commit.test(run.head_sha)
    )
      throw new Error('Missing nightly main.yml run');
    if (run.status !== 'completed' || run.conclusion !== 'success')
      throw new Error(`Nightly run ${run.id} is ${run.status} (${run.conclusion})`);
    return run;
  };
  const run = nightly();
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
    throw new Error('Nightly head is not an ancestor of the release source');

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
  const latest = nightly();
  if (
    latest.id !== run.id ||
    latest.run_attempt !== run.run_attempt ||
    latest.head_sha !== run.head_sha
  )
    throw new Error('Nightly evidence changed during release verification');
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
