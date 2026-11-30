import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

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
      expect(job).toBeDefined();
      const steps = job?.steps ?? [];
      const at = steps.findIndex((step) => step.name === irreversible);
      expect(at).toBeGreaterThan(0);
      expect(steps[at - 1]?.run).toBe(gate);
      expect(job?.permissions?.['actions']).toBe('read');
      expect(Object.keys(parsed.jobs)).not.toContain('nightly-gate');
    });
  }
});
