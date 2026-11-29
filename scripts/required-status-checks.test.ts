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

const OPT_IN_LABEL = "contains(github.event.pull_request.labels.*.name, 'ci')";
const FAST_TRACK_LABEL = "contains(github.event.pull_request.labels.*.name, 'fast-track')";

describe('required status check workflow contract', () => {
  // Pull request checks are opt-in (owner decision, 2026-11-29), so no check can be required: a
  // required context that only an opt-in run reports would block every pull request nobody labels.
  test('main requires no status check while pull request checks are opt-in', () => {
    expect(requiredStatusChecks.branch).toBe('main');
    expect(requiredStatusChecks.contexts).toEqual([]);
  });

  test('the pull request workflow starts only on a label change, never on open or push', () => {
    const trigger = pullRequestWorkflow.on;
    expect(triggersPullRequest(trigger)).toBe(true);
    expect(trigger).toEqual({ pull_request: { types: ['labeled', 'unlabeled'] } });
  });

  test('every pull request job that is not a called workflow needs the ci label', () => {
    const {
      evidence,
      browser,
      tests,
      'browser-selection': selection,
      ...always
    } = pullRequestWorkflow.jobs;
    for (const [name, job] of Object.entries(always)) {
      expect(job.if, `job ${name}`).toBe(`\${{ ${OPT_IN_LABEL} }}`);
    }
    // The tests and the browser selection also skip under fast-track.
    for (const job of [tests, selection]) {
      expect(job?.if).toBe(`\${{ ${OPT_IN_LABEL} && !${FAST_TRACK_LABEL} }}`);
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

  test('a label change restarts the run with the labels the pull request then has', () => {
    // The jobs read the pull request's labels, not the one just changed, so a newer run always
    // reflects the current set and may replace an older one.
    expect(pullRequestWorkflow.concurrency).toEqual({
      group: 'pull-request-${{ github.event.pull_request.number }}',
      'cancel-in-progress': true,
    });
  });

  test('main.yml runs nightly and on dispatch, never per push', () => {
    const trigger = mainWorkflow.on as Record<string, unknown>;
    expect(Object.keys(trigger).toSorted()).toEqual(['schedule', 'workflow_dispatch']);
  });

  test('the fast-track label skips only the tests and browser suites, and the evidence records them', () => {
    const label = FAST_TRACK_LABEL;
    const { jobs } = pullRequestWorkflow;
    const gated = Object.keys(jobs).filter((name) => jobs[name]?.if?.includes('fast-track'));
    expect(gated.toSorted()).toEqual(['browser-selection', 'tests']);
    for (const name of gated) {
      expect(jobs[name]?.if).toBe(`\${{ ${OPT_IN_LABEL} && !${label} }}`);
    }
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
