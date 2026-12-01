import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { REPOSITORY_ROOT } from './baseline-provenance.ts';

type Step = {
  uses?: string;
  with?: Record<string, string | boolean>;
};
type Job = {
  steps: Step[];
};

const workflow = Bun.YAML.parse(
  readFileSync(resolve(REPOSITORY_ROOT, '.github/workflows/visual-render.yml'), 'utf8'),
) as {
  permissions: Record<string, string>;
  jobs: { plan: Job; render: Job; merge: Job };
};
const baseline = readFileSync(
  resolve(REPOSITORY_ROOT, '.github/workflows/baseline-refresh.yml'),
  'utf8',
);
const workflowText = readFileSync(
  resolve(REPOSITORY_ROOT, '.github/workflows/visual-render.yml'),
  'utf8',
);

describe('the visual render workflow', () => {
  test('has only read permissions and reuses the baseline workflow action pins', () => {
    expect(workflow.permissions).toEqual({ contents: 'read', actions: 'read' });
    for (const job of Object.values(workflow.jobs)) {
      const actions = job.steps.flatMap((step) => step.uses ?? []);
      expect(actions.length).toBeGreaterThan(0);
      for (const action of actions) {
        expect(action).toMatch(/@[0-9a-f]{40}$/u);
        expect(baseline).toContain(`uses: ${action} `);
      }
      const checkouts = job.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));
      expect(checkouts.length).toBeGreaterThan(0);
      for (const checkout of checkouts) expect(checkout.with?.['persist-credentials']).toBe(false);
    }
  });

  test('offers a narrowly scoped native source-build witness to the ARM renderer', () => {
    expect(workflowText).toContain('force_native_build:');
    expect(workflowText).toContain('BASELINE_FORCE_NATIVE_BUILD:');
    expect(workflowText).toContain('Force better-sqlite3 to compile from source');
  });
});
