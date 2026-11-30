import { describe, expect, test } from 'bun:test';

import requiredStatusChecks from '../.github/required-status-checks.json';
import { protectionDifferences } from './required-status-checks.ts';

type WorkflowTrigger = string | string[] | Record<string, Record<string, unknown> | null>;
type WorkflowJob = { name?: string; needs?: string | string[]; if?: string };

const pullRequestWorkflow = Bun.YAML.parse(
  await Bun.file(new URL('../.github/workflows/pull-request.yml', import.meta.url)).text(),
) as { on: WorkflowTrigger; jobs: Record<string, WorkflowJob> };
const mainWorkflow = Bun.YAML.parse(
  await Bun.file(new URL('../.github/workflows/main.yml', import.meta.url)).text(),
) as { on: WorkflowTrigger };

function triggersPullRequest(trigger: WorkflowTrigger): boolean {
  if (typeof trigger === 'string') return trigger === 'pull_request';
  if (Array.isArray(trigger)) return trigger.includes('pull_request');
  return Object.hasOwn(trigger, 'pull_request');
}

describe('required status check workflow contract', () => {
  test('each required context names exactly one pull request job', () => {
    expect(requiredStatusChecks.branch).toBe('main');
    expect(requiredStatusChecks.contexts).toHaveLength(1);
    for (const context of requiredStatusChecks.contexts) {
      const matchingJobs = Object.values(pullRequestWorkflow.jobs).filter(
        (job) => job.name === context,
      );
      expect(matchingJobs, `Jobs named "${context}" in pull-request.yml`).toHaveLength(1);
    }
  });

  test('the required evidence job runs regardless of every other job result', () => {
    const { evidence, ...prerequisites } = pullRequestWorkflow.jobs;
    expect([evidence?.name]).toEqual(requiredStatusChecks.contexts);
    const needs = [evidence?.needs ?? []].flat();
    expect(needs.toSorted()).toEqual(Object.keys(prerequisites).toSorted());
    expect(evidence?.if).toMatch(/^(?:always\(\)|\$\{\{\s*always\(\)\s*\}\})$/);
  });

  test('the pull request trigger has no filters that can suppress the required check', () => {
    const trigger = pullRequestWorkflow.on;
    expect(triggersPullRequest(trigger)).toBe(true);
    if (typeof trigger === 'string' || Array.isArray(trigger)) return;
    const options = Object.hasOwn(trigger, 'pull_request') ? trigger['pull_request'] : null;
    for (const filter of ['paths', 'paths-ignore', 'branches', 'branches-ignore']) {
      expect(Object.hasOwn(options ?? {}, filter), `pull_request filter "${filter}"`).toBe(false);
    }
  });

  test('the fast-track label skips only the tests and browser suites, and the evidence records them', () => {
    const label = "contains(github.event.pull_request.labels.*.name, 'fast-track')";
    const trigger = pullRequestWorkflow.on as Record<string, { types?: string[] } | null>;
    expect(trigger['pull_request']?.types).toEqual([
      'opened',
      'synchronize',
      'reopened',
      'labeled',
      'unlabeled',
    ]);
    const { jobs } = pullRequestWorkflow;
    const gated = Object.keys(jobs).filter((name) => jobs[name]?.if?.includes('fast-track'));
    expect(gated.toSorted()).toEqual(['browser-selection', 'tests']);
    for (const name of gated) expect(jobs[name]?.if).toBe(`\${{ !${label} }}`);
    expect([jobs['browser']?.needs].flat()).toEqual(['browser-selection']);
    const receipt = (
      jobs['evidence'] as WorkflowJob & { steps: { id?: string; env?: Record<string, string> }[] }
    ).steps.find((step) => step.id === 'receipt');
    expect(receipt?.env?.['CI_EVIDENCE_NOT_APPLICABLE']).toStartWith(
      `\${{ ${label} && '["tests","browser-selection","browser"]' || `,
    );
  });

  test('main.yml cannot report its same-named job on pull_request', () => {
    expect(triggersPullRequest(mainWorkflow.on)).toBe(false);
  });
});

describe('classic branch protection verification', () => {
  const match = {
    required_status_checks: { contexts: ['Evidence aggregate'] },
    enforce_admins: { enabled: true },
  };

  test('accepts the required context with administrator enforcement', () => {
    expect(protectionDifferences(match)).toEqual([]);
  });

  test('reports a missing context when status checks are disabled', () => {
    expect(protectionDifferences({ ...match, required_status_checks: null })).toEqual([
      'required_status_checks.contexts is []. Expected ["Evidence aggregate"].',
    ]);
  });

  test('reports an extra context', () => {
    expect(
      protectionDifferences({
        ...match,
        required_status_checks: { contexts: ['Evidence aggregate', 'Extra check'] },
      }),
    ).toEqual([
      'required_status_checks.contexts is ["Evidence aggregate","Extra check"]. Expected ["Evidence aggregate"].',
    ]);
  });

  test('reports disabled administrator enforcement', () => {
    expect(protectionDifferences({ ...match, enforce_admins: { enabled: false } })).toEqual([
      'enforce_admins.enabled is false. Expected true.',
    ]);
  });
});
