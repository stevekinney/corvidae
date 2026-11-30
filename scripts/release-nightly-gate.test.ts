import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
        run: 'bun nightly-gate/scripts/chef/visual-nightly-release.ts "$GITHUB_REPOSITORY" "$GITHUB_SHA"',
      });
      expect(job?.permissions?.['actions']).toBe('read');
      expect(Object.keys(parsed.jobs)).not.toContain('nightly-gate');
    });
  }
});

test('the required release job runs the same source check against the triggering SHA', () => {
  const gate = Bun.YAML.parse(
    readFileSync(join(root, '.github/workflows/visual-nightly-release.yml'), 'utf8'),
  ) as { on: Record<string, unknown>; jobs: { verify: Job } };
  expect(Object.keys(gate.on)).toEqual(['workflow_call']);
  expect(gate.jobs.verify.steps.at(-1)?.run).toBe(
    'bun scripts/chef/visual-nightly-release.ts "$GITHUB_REPOSITORY" "$GITHUB_SHA"',
  );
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
};
const fullReceipt = {
  sha: head,
  exitCode: 0,
  requestedScope: 'all',
  componentScope: 'all',
  shards: 6,
  imageCount: 25,
  chromiumRasterizationFlag: '--disable-skia-runtime-opts',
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
  const runner: Runner = (args) => {
    const reply = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
    if (args[1] === 'run') {
      expect(args).toContain('42');
      expect(args).toContain(`visual-fixture-nightly-${head}-1`);
      return { code: missing ? 1 : 0, stdout: '', stderr: '' };
    }
    switch (args[2]) {
      case `repos/${repository}`:
        return reply({ default_branch: 'main' });
      case `repos/${repository}/actions/workflows/main.yml/runs?branch=main&event=schedule&per_page=1`:
        return reply({ workflow_runs: [listings++ === 0 ? run : newer].filter(({ id }) => id) });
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

test('accepts the latest green scheduled main run with an exact-head full artifact', () => {
  expect(verify()).toContain('run 42 verified');
});

test.each([
  [{ run: { ...scheduledRun, id: 0 } }, 'Missing scheduled'],
  [{ run: { ...scheduledRun, event: 'workflow_dispatch' } }, 'Missing scheduled'],
  [{ run: { ...scheduledRun, conclusion: 'failure' } }, 'failure'],
  [{ run: { ...scheduledRun, conclusion: 'cancelled' } }, 'cancelled'],
  [{ run: { ...scheduledRun, status: 'in_progress' } }, 'in_progress'],
  [{ status: 'diverged' }, 'ancestor'],
  [{ mergeBase: source }, 'ancestor'],
  [{ newer: { ...scheduledRun, id: 43, status: 'queued', conclusion: '' } }, 'queued'],
  [{ newer: { ...scheduledRun, id: 43, conclusion: 'failure' } }, 'failure'],
  [{ newer: { ...scheduledRun, run_attempt: 2 } }, 'changed during release verification'],
  [{ receipt: { ...fullReceipt, sha: source } }, 'full fixture receipt'],
  [{ receipt: { ...fullReceipt, componentScope: 'button' } }, 'full fixture receipt'],
  [{ missing: true }, 'Missing full visual nightly artifact'],
  [{ jobName: 'Manual visual diff / Merge' }, 'Missing passing Visual fixture nightly job'],
  [{ jobConclusion: 'failure' }, 'Missing passing Visual fixture nightly job'],
] as const)('fails closed on %j', (options, reason) => {
  expect(() => verify(options)).toThrow(reason);
});
