import { describe, expect, test } from 'bun:test';

import requiredStatusChecks from '../.github/required-status-checks.json';
import { protectionDifferences } from './required-status-checks.ts';

type WorkflowTrigger = string | string[] | Record<string, Record<string, unknown> | null>;
type WorkflowJob = { name?: string; needs?: string | string[]; if?: string };

const pullRequestWorkflow = Bun.YAML.parse(
  await Bun.file(new URL('../.github/workflows/pull-request.yml', import.meta.url)).text(),
) as {
  on: WorkflowTrigger;
  concurrency: unknown;
  jobs: Record<string, WorkflowJob>;
};
const mainWorkflow = Bun.YAML.parse(
  await Bun.file(new URL('../.github/workflows/main.yml', import.meta.url)).text(),
) as { on: WorkflowTrigger };

function triggersPullRequest(trigger: WorkflowTrigger): boolean {
  if (typeof trigger === 'string') return trigger === 'pull_request';
  if (Array.isArray(trigger)) return trigger.includes('pull_request');
  return Object.hasOwn(trigger, 'pull_request');
}

const OPT_IN_LABEL = "github.event.label.name == 'ci'";

describe('required status check workflow contract', () => {
  // Pull request checks are opt-in (owner decision, 2026-11-29), so no check can be required: a
  // required context that only an opt-in run reports would block every pull request nobody labels.
  test('main requires no status check while pull request checks are opt-in', () => {
    expect(requiredStatusChecks.branch).toBe('main');
    expect(requiredStatusChecks.contexts).toEqual([]);
  });

  test('the pull request workflow runs only when the ci label is added', () => {
    const trigger = pullRequestWorkflow.on;
    expect(triggersPullRequest(trigger)).toBe(true);
    expect(trigger).toEqual({ pull_request: { types: ['labeled'] } });
  });

  test('every pull request job that is not a called workflow is gated on the ci label', () => {
    const { evidence, browser, ...gated } = pullRequestWorkflow.jobs;
    for (const [name, job] of Object.entries(gated)) {
      expect(job.if, `job ${name}`).toBe(`\${{ ${OPT_IN_LABEL} }}`);
    }
    // The browser job needs the gated selection job, so it skips with it.
    expect([browser?.needs ?? []].flat()).toEqual(['browser-selection']);
    // The aggregate still reports every result of a labeled run, failures included.
    const needs = [evidence?.needs ?? []].flat();
    expect(needs.toSorted()).toEqual(
      Object.keys(pullRequestWorkflow.jobs)
        .filter((name) => name !== 'evidence')
        .toSorted(),
    );
    expect(evidence?.if).toBe(`\${{ always() && ${OPT_IN_LABEL} }}`);
  });

  test('adding another label never cancels an in-progress ci run', () => {
    expect(pullRequestWorkflow.concurrency).toEqual({
      group: 'pull-request-${{ github.event.pull_request.number }}-${{ github.event.label.name }}',
      'cancel-in-progress': true,
    });
  });

  test('main.yml runs nightly and on dispatch, never per push', () => {
    const trigger = mainWorkflow.on as Record<string, unknown>;
    expect(Object.keys(trigger).toSorted()).toEqual(['schedule', 'workflow_dispatch']);
  });

  test('main.yml cannot report its same-named job on pull_request', () => {
    expect(triggersPullRequest(mainWorkflow.on)).toBe(false);
  });
});

describe('classic branch protection verification', () => {
  const match = {
    required_status_checks: null,
    enforce_admins: { enabled: true },
  };

  test('accepts protection that requires no status check, with administrator enforcement', () => {
    expect(protectionDifferences(match)).toEqual([]);
    expect(protectionDifferences({ ...match, required_status_checks: { contexts: [] } })).toEqual(
      [],
    );
  });

  test('reports a context that is still required, which an unlabeled pull request never reports', () => {
    expect(
      protectionDifferences({
        ...match,
        required_status_checks: { contexts: ['Evidence aggregate'] },
      }),
    ).toEqual(['required_status_checks.contexts is ["Evidence aggregate"]. Expected [].']);
  });

  test('reports disabled administrator enforcement', () => {
    expect(protectionDifferences({ ...match, enforce_admins: { enabled: false } })).toEqual([
      'enforce_admins.enabled is false. Expected true.',
    ]);
  });
});
