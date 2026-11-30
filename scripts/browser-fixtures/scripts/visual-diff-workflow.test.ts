import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

const workflow = (name: string) =>
  readFileSync(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url), 'utf8');

test('runs the matching focused arms only after planning and refuses failed or nondeterministic renders', () => {
  const diff = workflow('visual-diff');
  expect(Object.keys((Bun.YAML.parse(diff) as { on: object }).on).toSorted()).toEqual([
    'workflow_call',
    'workflow_dispatch',
  ]);
  expect(diff).toContain('ref must be an exact candidate SHA');
  expect(diff).toContain('components must name one or more fixture component slugs');
  expect(diff).toContain('git merge-base refs/remotes/origin/main "$head"');
  expect(diff).toContain('evidence-plan.ts --base "$base" --json');
  for (const [arm, revision] of [
    ['before', 'base'],
    ['after', 'head'],
  ] as const) {
    const job = diff.split(`\n  ${arm}:\n`)[1]?.split(/\n  \w+:\n/)[0];
    expect(job).toContain('needs: plan');
    expect(job).toContain('ref: ${{ needs.plan.outputs.' + revision + ' }}');
    expect(job).toContain('components: ${{ needs.plan.outputs.components }}');
    expect(job).toContain('verify_determinism: true');
  }
  const compare = diff.split('\n  compare:\n')[1];
  expect(compare).toBeDefined();
  expect(compare).not.toContain('continue-on-error');
  expect(compare).toContain('test "$BEFORE_RESULT" = success && test "$AFTER_RESULT" = success');
  expect(compare).toContain('visual-diff-${{ github.run_id }}');
  for (const [, pin] of diff.matchAll(/uses: [^\s]+@([^\s]+)/g))
    expect(pin).toMatch(/^[a-f0-9]{40}$/);
});

test('publishes the full receipt only from the existing main schedule', () => {
  const main = workflow('main');
  const job = main.split('\n  visual-fixture-nightly:\n')[1]?.split('\n  test-durations:')[0];
  expect(job).toContain('name: Visual fixture nightly');
  expect(job).toContain("github.event_name == 'schedule'");
  expect(job).toContain('ref: ${{ github.sha }}');
  expect(job).toContain("components: ''");
  expect(workflow('visual-render')).toContain("if: ${{ needs.plan.outputs.components == 'all' }}");
  expect(workflow('pull-request')).not.toContain('visual-diff.yml');
});
