import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import {
  FIXTURE_RASTERIZATION_FLAG,
  FIXTURE_RASTERIZATION_SWITCHES,
} from '../components/examples/browser/fixture-support/scripts/historical-capture.ts';
import type { Runner } from './chef/process-runner.ts';
import { verifyVisualNightly } from './chef/visual-nightly-release.ts';

// Nothing releases on a red nightly (owner decision, 2026-11-29). The check runs inside the job
// that publishes, as the step right before the irreversible one, so a nightly that turns red while
// packaging or an environment approval waits still stops the release.
const root = join(import.meta.dir, '..');
const gate = 'bun nightly-gate/scripts/chef/nightly.ts gate --repository "$GITHUB_REPOSITORY"';

interface Step {
  name?: string;
  run?: string;
}
interface Job {
  permissions?: Record<string, string>;
  needs?: string[];
  name?: string;
  uses?: string;
  steps: Step[];
}

const releases = [
  ['cinder-npm-release.yml', 'publish', 'Verify tarball and publish using npm trusted publishing'],
  ['interborough-npm-release.yml', 'publish', 'Publish the tested tarball'],
  ['interborough-homebrew-release.yml', 'release', 'Pin the release tag to the tested source'],
] as const;

describe('release workflows wait on a green nightly', () => {
  for (const [workflow, jobName, irreversible] of releases) {
    test(`${workflow} checks the nightly in ${jobName}, right before "${irreversible}"`, () => {
      const parsed = Bun.YAML.parse(
        readFileSync(join(root, '.github/workflows', workflow), 'utf8'),
      ) as { jobs: Record<string, Job> };
      const job = parsed.jobs[jobName];
      expect(job?.needs).toContain('visual-nightly-release-evidence');
      expect(parsed.jobs['visual-nightly-release-evidence']).toMatchObject({
        name: 'Visual nightly release evidence',
        uses: './.github/workflows/visual-nightly-release.yml',
        permissions: { contents: 'read', actions: 'read' },
      });
      const steps = job?.steps ?? [];
      const at = steps.findIndex((step) => step.name === irreversible);
      expect(at).toBeGreaterThan(0);
      expect(steps[at - 1]?.run).toBe(gate);
      expect(steps[at - 2]).toMatchObject({
        name: 'Recheck visual nightly release evidence',
        run:
          workflow === 'cinder-npm-release.yml'
            ? 'bun nightly-gate/scripts/chef/visual-nightly-release.ts "$GITHUB_REPOSITORY" "$RELEASE_SOURCE"'
            : 'bun nightly-gate/scripts/chef/visual-nightly-release.ts "$GITHUB_REPOSITORY" "$GITHUB_SHA"',
      });
      expect(job?.permissions?.['actions']).toBe('read');
      expect(Object.keys(parsed.jobs)).not.toContain('nightly-gate');
    });
  }
});

test('the required release job checks the selected source and defaults to the triggering SHA', () => {
  const gate = Bun.YAML.parse(
    readFileSync(join(root, '.github/workflows/visual-nightly-release.yml'), 'utf8'),
  ) as { on: Record<string, unknown>; jobs: { verify: Job } };
  expect(Object.keys(gate.on)).toEqual(['workflow_call']);
  expect(gate.jobs.verify.steps.at(-1)).toMatchObject({
    env: { RELEASE_SOURCE: '${{ inputs.source-sha || github.sha }}' },
    run: 'bun scripts/chef/visual-nightly-release.ts "$GITHUB_REPOSITORY" "$RELEASE_SOURCE"',
  });
});

/** Every file the script loads, following relative imports from `entry`. */
function importClosure(entry: string): string[] {
  const seen = new Set<string>();
  const pending = [entry];
  const transpiler = new Bun.Transpiler({ loader: 'ts' });
  for (let file = pending.pop(); file !== undefined; file = pending.pop()) {
    if (seen.has(file)) continue;
    seen.add(file);
    const code = readFileSync(join(root, file), 'utf8').replace(/^#!.*\n/, '');
    for (const { path } of transpiler.scanImports(code))
      if (path.startsWith('.')) pending.push(join(dirname(file), path));
  }
  return [...seen];
}

// The gate scripts run from a sparse checkout, so an import outside it fails only at publish time.
test.each([
  ['visual-nightly-release.yml', 'verify'],
  ['cinder-npm-release.yml', 'publish'],
  ['interborough-npm-release.yml', 'publish'],
  ['interborough-homebrew-release.yml', 'release'],
] as const)('%s checks out every file its nightly gates import', (workflow, jobName) => {
  const parsed = Bun.YAML.parse(
    readFileSync(join(root, '.github/workflows', workflow), 'utf8'),
  ) as { jobs: Record<string, { steps: { with?: { 'sparse-checkout'?: string } }[] }> };
  const checkedOut = parsed.jobs[jobName]?.steps
    .flatMap((step) => step.with?.['sparse-checkout']?.trim().split('\n') ?? [])
    .filter((path) => path !== 'package.json');
  const needed = ['scripts/chef/visual-nightly-release.ts', 'scripts/chef/nightly.ts'].flatMap(
    importClosure,
  );
  expect(
    needed.filter((file) => !checkedOut?.some((directory) => file.startsWith(`${directory}/`))),
  ).toEqual([]);
});

const head = 'a'.repeat(40);
const source = 'b'.repeat(40);
const repository = 'stevekinney/corvidae';
const scheduledRun = {
  id: 42,
  run_attempt: 1,
  event: 'schedule',
  head_branch: 'main',
  head_sha: head,
  status: 'completed',
  conclusion: 'success',
  displayTitle: 'Nightly',
};
const fullReceipt = {
  sha: head,
  exitCode: 0,
  requestedScope: 'all',
  componentScope: 'all',
  shards: 6,
  imageCount: 25,
  chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
};

function verify({
  run = scheduledRun,
  status = 'ahead',
  receipt = fullReceipt,
  missing = false,
  jobConclusion = 'success',
  newer = scheduledRun,
  mergeBase = head,
  jobName = 'Visual fixture nightly / Merge',
} = {}) {
  let listings = 0;
  let current = run;
  const runner: Runner = (args) => {
    const reply = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
    if (args[1] === 'run' && args[2] === 'download') {
      expect(args).toContain('42');
      expect(args).toContain(`visual-fixture-nightly-${head}-1`);
      return { code: missing ? 1 : 0, stdout: '', stderr: '' };
    }
    if (args[1] === 'run') {
      // Each read of the nightly starts unfiltered; the second read sees `newer`.
      if (!args.includes('--event')) {
        current = listings++ === 0 ? run : newer;
        return reply([]);
      }
      const event = args[args.indexOf('--event') + 1];
      const completedOnly = args.includes('--status');
      // An older green run sits beneath every newer one, as it would on GitHub.
      const older = { ...scheduledRun, id: 7, createdAt: '2026-12-01T00:00:00Z' };
      return reply(
        [{ ...current, createdAt: '2026-12-02T00:00:00Z' }, ...(current === run ? [] : [older])]
          .filter((listed) => listed.id && listed.event === event)
          .filter((listed) => !completedOnly || listed.status === 'completed')
          .map((listed) => ({
            databaseId: listed.id,
            conclusion: listed.conclusion,
            headSha: listed.head_sha,
            url: '',
            createdAt: listed.createdAt,
            event: listed.event,
            displayTitle: listed.displayTitle,
          })),
      );
    }
    switch (args[2]) {
      case `repos/${repository}`:
        return reply({ default_branch: 'main' });
      case `repos/${repository}/actions/runs/${current.id}`:
        return reply(current);
      case `repos/${repository}/actions/runs/42/attempts/1/jobs?per_page=100`:
        return reply({
          jobs: [
            {
              name: jobName,
              status: 'completed',
              conclusion: jobConclusion,
            },
          ],
        });
      case `repos/${repository}/compare/${head}...${source}`:
        return reply({ status, merge_base_commit: { sha: mergeBase } });
      default:
        throw new Error(`Unexpected provider query ${args.join(' ')}`);
    }
  };
  return verifyVisualNightly(repository, source, runner, () => JSON.stringify(receipt));
}

test.each(['schedule', 'workflow_dispatch'])(
  'accepts the latest green %s nightly with an exact-head full artifact',
  (event) => {
    const run = { ...scheduledRun, event };
    expect(verify({ run, newer: run })).toContain('run 42 verified');
  },
);

test.each([
  [{ run: { ...scheduledRun, id: 0 } }, 'Missing nightly'],
  [
    { run: { ...scheduledRun, event: 'workflow_dispatch', displayTitle: 'Main' } },
    'Missing nightly',
  ],
  [{ run: { ...scheduledRun, conclusion: 'failure' } }, 'failure'],
  [{ run: { ...scheduledRun, conclusion: 'cancelled' } }, 'cancelled'],
  [{ run: { ...scheduledRun, status: 'in_progress', conclusion: '' } }, 'in_progress'],
  [{ newer: { ...scheduledRun, id: 43, status: 'queued', conclusion: '' } }, 'queued'],
  [{ status: 'diverged' }, 'ancestor'],
  [{ mergeBase: source }, 'ancestor'],
  [{ newer: { ...scheduledRun, id: 43, conclusion: 'failure' } }, 'failure'],
  [{ newer: { ...scheduledRun, run_attempt: 2 } }, 'changed during release verification'],
  [{ receipt: { ...fullReceipt, sha: source } }, 'full fixture receipt'],
  [{ receipt: { ...fullReceipt, componentScope: 'button' } }, 'full fixture receipt'],
  [
    {
      receipt: { ...fullReceipt, chromiumRasterizationFlag: FIXTURE_RASTERIZATION_SWITCHES[0] },
    },
    'full fixture receipt',
  ],
  [{ missing: true }, 'Missing full visual nightly artifact'],
  [{ jobName: 'Manual visual diff / Merge' }, 'Missing passing Visual fixture nightly job'],
  [{ jobConclusion: 'failure' }, 'Missing passing Visual fixture nightly job'],
] as const)('fails closed on %j', (options, reason) => {
  expect(() => verify(options)).toThrow(reason);
});
