import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

type Step = {
  if?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, unknown>;
  'continue-on-error'?: boolean;
};

type Job = {
  uses?: string;
  needs?: string | string[];
  if?: string;
  with?: Record<string, unknown>;
  outputs?: Record<string, string>;
  steps?: Step[];
  'continue-on-error'?: boolean;
};

function workflow(name: string) {
  return Bun.YAML.parse(
    readFileSync(new URL(`../../../../../.github/workflows/${name}.yml`, import.meta.url), 'utf8'),
  ) as {
    on: Record<string, { inputs?: Record<string, { required?: boolean }> }>;
    jobs: Record<string, Job>;
  };
}

const diff = workflow('visual-diff');
const renderer = workflow('visual-render');
const rendererReference = './.github/workflows/visual-render.yml';

test('requires success from applicable render jobs and conditionally downloads their artifacts', () => {
  const inputs = renderer.on['workflow_call']?.inputs ?? {};
  const plan = diff.jobs['plan'];
  const compare = diff.jobs['compare'];
  const references = Object.entries(diff.jobs).filter(([, job]) => job.uses === rendererReference);
  expect(references.map(([name]) => name).toSorted()).toEqual(['after', 'before']);
  expect(compare?.needs).toEqual(
    expect.arrayContaining(['plan', ...references.map(([name]) => name)]),
  );
  expect(compare?.['continue-on-error']).toBeUndefined();

  const gate = compare?.steps?.find((step) => step.run !== undefined);
  expect(gate?.['continue-on-error']).toBeUndefined();
  for (const [name, job] of references) {
    expect(job.needs).toBe('plan');
    for (const input of Object.keys(job.with ?? {})) expect(inputs, input).toHaveProperty(input);
    expect(job.with?.['publish_repeat']).toBe(true);
    expect(job.with?.['verify_determinism']).toBeUndefined();
    const download = compare?.steps?.find(
      (step) =>
        step.with?.['name'] ===
        'visual-render-${{ needs.plan.outputs.' +
          (name === 'before' ? 'base' : 'head') +
          ' }}-diff-' +
          name +
          '-${{ github.run_attempt }}-repeat',
    );
    expect(download?.with?.['path']).toBe('${{ runner.temp }}/visual-' + name + '-repeat');
    const comparison = compare?.steps?.find((step) => step.run?.includes('visual-diff.ts'));
    expect(comparison?.run).toContain(
      '--' + name + '-repeat "$RUNNER_TEMP/visual-' + name + '-repeat"',
    );
    expect(job.with?.['ref']).toBe(
      '${{ needs.plan.outputs.' + (name === 'before' ? 'base' : 'head') + ' }}',
    );
    const scope = 'needs.plan.outputs.' + name + '_components';
    expect(job.with?.['components']).toBe('${{ ' + scope + ' }}');
    expect(job.if).toContain(scope + " != ''");
    expect(download?.if).toBe(job.if);
    const primaryDownload = compare?.steps?.find(
      (step) => step.with?.['path'] === '${{ runner.temp }}/visual-' + name,
    );
    expect(primaryDownload?.if).toBe(job.if);
    const result = '${{ needs.' + name + '.result }}';
    const variable = Object.entries(gate?.env ?? {}).find(([, value]) => value === result)?.[0];
    expect(variable, name).toBeDefined();
    expect(gate?.run).toContain(
      'require_arm "$' + name.toUpperCase() + '_COMPONENTS" "$' + variable + '"',
    );
  }

  const selection = plan?.steps?.find((step) => step.run?.includes('visual-diff-selection.ts'));
  expect(selection?.run).toContain(
    'visual-diff-selection.ts "$base" "$head" "$COMPONENTS" "$RUNNER_TEMP/evidence-plan.json" "$GITHUB_OUTPUT"',
  );
  for (const output of ['base', 'head', 'before_components', 'after_components', 'selection']) {
    expect(plan?.outputs).toHaveProperty(output);
  }
  const actionReferences = Object.values(diff.jobs).flatMap((job) =>
    (job.steps ?? []).flatMap((step) => (step.uses ? [step.uses] : [])),
  );
  expect(actionReferences.length).toBeGreaterThan(0);
  for (const action of actionReferences) expect(action).toMatch(/@[a-f0-9]{40}$/u);
});

test('routes full fixture capture through the main schedule and keeps it off pull requests', () => {
  const main = workflow('main');
  expect(main.on).toHaveProperty('schedule');
  const nightly = Object.values(main.jobs).filter((job) => job.uses === rendererReference);
  expect(nightly).toHaveLength(1);
  expect(nightly[0]?.if).toContain("github.event_name == 'schedule'");
  for (const job of Object.values(workflow('pull-request').jobs)) {
    expect(job.uses).not.toBe(rendererReference);
    expect(job.uses).not.toBe('./.github/workflows/visual-diff.yml');
  }
});
