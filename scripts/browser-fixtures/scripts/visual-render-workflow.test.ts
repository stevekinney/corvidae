import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { REPOSITORY_ROOT, REQUIRED_BASELINE_ARCHITECTURE } from './baseline-provenance.ts';

type Step = {
  id?: string;
  uses?: string;
  name?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, string | boolean>;
};
type Job = {
  'runs-on': string;
  'timeout-minutes'?: number;
  container?: unknown;
  needs?: string | string[];
  if?: string;
  outputs?: Record<string, string>;
  strategy?: { 'fail-fast': boolean; matrix: { shard: number[]; pass: string } };
  steps: Step[];
};

const workflow = Bun.YAML.parse(
  readFileSync(resolve(REPOSITORY_ROOT, '.github/workflows/visual-render.yml'), 'utf8'),
) as {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: { plan: Job; render: Job; merge: Job };
};
const baseline = readFileSync(
  resolve(REPOSITORY_ROOT, '.github/workflows/baseline-refresh.yml'),
  'utf8',
);
const { plan, render, merge } = workflow.jobs;
const SHARD_COUNT = 6;
const plannedComponents = '${{ needs.plan.outputs.components }}';
const script = 'bun scripts/browser-fixtures/scripts/render-fixtures-ci.ts';
const stem = '${{ needs.plan.outputs.artifact_stem }}';
const checkDeterminism = "needs.plan.outputs.verify_determinism == 'true'";
const callerRevision = '${{ github.sha }}';

describe('the visual render workflow', () => {
  test('only exposes dispatch and reuse with required components', () => {
    const inputs = {
      ref: { type: 'string', default: '' },
      components: { type: 'string', required: true },
      publish: { type: 'boolean', default: true },
      artifact_suffix: { type: 'string', default: '' },
      verify_determinism: { type: 'boolean', default: false },
    };
    expect(Object.keys(workflow.on).toSorted()).toEqual(['workflow_call', 'workflow_dispatch']);
    expect(workflow.on['workflow_dispatch']).toMatchObject({ inputs });
    expect(workflow.on['workflow_call']).toEqual({ inputs });
  });

  test('allows full coverage only from scheduled Main at its exact SHA', () => {
    const main = Bun.YAML.parse(
      readFileSync(resolve(REPOSITORY_ROOT, '.github/workflows/main.yml'), 'utf8'),
    ) as { on: { schedule?: unknown }; jobs: Record<string, unknown> };
    expect(main.on.schedule).toBeDefined();
    expect(main.jobs['visual-render']).toMatchObject({
      if: "${{ (inputs.chef_candidate == '' || inputs.chef_candidate == github.sha) && github.event_name == 'schedule' && github.ref == 'refs/heads/main' }}",
      uses: './.github/workflows/visual-render.yml',
      with: { ref: '${{ github.sha }}', components: 'all', verify_determinism: true },
    });
    const planning = plan.steps.find((step) => step.id === 'plan');
    expect(planning?.env?.['SCHEDULED_MAIN']).toBe(
      "${{ github.event_name == 'schedule' && github.ref == 'refs/heads/main' && github.workflow_ref == format('{0}/.github/workflows/main.yml@{1}', github.repository, github.ref) }}",
    );
    expect(planning?.env?.['CALLER_SHA']).toBe(callerRevision);
    expect(planning?.run).toContain(
      'if [[ "$SCHEDULED_MAIN" == true && "$sha" == "$CALLER_SHA" && ( -z "$RENDER_COMPONENTS" || "$RENDER_COMPONENTS" == all ) ]]; then\n  RENDER_COMPONENTS=all',
    );
  });

  test('takes focused scope and determinism only from inputs and rejects empty scope', () => {
    const planning = plan.steps.find((step) => step.id === 'plan');
    expect(planning?.env?.['VERIFY_DETERMINISM']).toBe('${{ inputs.verify_determinism }}');
    expect(planning?.env?.['RENDER_COMPONENTS']).toBe('${{ inputs.components }}');
    expect(planning?.run).toContain(
      'elif [[ ! "$RENDER_COMPONENTS" =~ ^[a-z0-9]+(-[a-z0-9]+)*(,[a-z0-9]+(-[a-z0-9]+)*)*$ || ",$RENDER_COMPONENTS," == *,all,* ]]; then\n  echo "components must name one or more fixture component slugs. Full coverage requires scheduled Main at its exact SHA." >&2\n  exit 1',
    );
  });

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
    for (const job of [render, merge]) {
      expect(job.steps).toContainEqual({
        uses: expect.stringMatching(/^oven-sh\/setup-bun@/u),
        with: { 'bun-version-file': 'package.json' },
      });
      expect(job.steps).toContainEqual({ run: 'bun install --frozen-lockfile' });
    }
  });

  test('resolves the input ref or caller revision and exports the full SHA', () => {
    const checkout = plan.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['ref']).toBe('${{ inputs.ref || github.sha }}');
    const planning = plan.steps.find((step) => step.id === 'plan');
    expect(planning?.run).toContain('sha="$(git rev-parse --verify HEAD)"');
    expect(planning?.run).toContain('printf \'sha=%s\\n\' "$sha"');
    expect(plan.outputs).toEqual({
      sha: '${{ steps.plan.outputs.sha }}',
      artifact_stem: '${{ steps.plan.outputs.artifact_stem }}',
      verify_determinism: '${{ steps.plan.outputs.verify_determinism }}',
      passes: '${{ steps.plan.outputs.passes }}',
      components: '${{ steps.plan.outputs.components }}',
    });
    expect(planning?.env?.['ARTIFACT_SUFFIX']).toBe('${{ inputs.artifact_suffix }}');
    expect(planning?.run).toContain('"$sha${ARTIFACT_SUFFIX:+-$ARTIFACT_SUFFIX}"');
    expect(planning?.run).toContain('printf \'components=%s\\n\' "$RENDER_COMPONENTS"');
    expect(planning?.run).toContain(
      `passes='["a"]'
if [[ "$VERIFY_DETERMINISM" == true ]]; then
  passes='["a","b"]'
fi`,
    );
    expect(planning?.run).toContain('printf \'passes=%s\\n\' "$passes"');
    expect(planning?.run).toContain('} >> "$GITHUB_OUTPUT"');
  });

  test('renders each planned shard and pass on native arm64 against the pinned source', () => {
    expect(REQUIRED_BASELINE_ARCHITECTURE).toBe('arm64');
    expect(render.needs).toBe('plan');
    expect(render['runs-on']).toBe('ubuntu-24.04-arm');
    expect(render.container).toBeUndefined();
    expect(render['timeout-minutes']).toBe(30);
    expect(render.strategy).toEqual({
      'fail-fast': false,
      matrix: {
        shard: [1, 2, 3, 4, 5, 6],
        pass: '${{ fromJSON(needs.plan.outputs.passes) }}',
      },
    });
    const checkouts = render.steps.filter((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkouts.map((step) => step.with?.['ref'])).toEqual([
      callerRevision,
      '${{ needs.plan.outputs.sha }}',
    ]);
    expect(checkouts[1]?.with?.['path']).toBe('render-source');
    expect(render.steps).toContainEqual({
      env: {
        RENDER_COMPONENTS: plannedComponents,
      },
      run: `${script} render --shard=\${{ matrix.shard }}/6 --out "$RUNNER_TEMP/visual-render-shard" --source-directory render-source --components "$RENDER_COMPONENTS"`,
    });
    expect(
      render.steps.find((step) => step.uses?.startsWith('actions/upload-artifact@')),
    ).toMatchObject({
      if: '${{ always() }}',
      with: {
        name: `visual-render-shard-${stem}-\${{ matrix.pass }}-\${{ matrix.shard }}`,
        path: '${{ runner.temp }}/visual-render-shard/',
        'if-no-files-found': 'ignore',
      },
    });
  });

  test('merges and publishes pass a, and requires pass b to be byte-identical when requested', () => {
    expect(merge.needs).toEqual(['plan', 'render']);
    expect(merge.if).toBe('${{ !cancelled() }}');
    expect(
      merge.steps.find((step) => step.uses?.startsWith('actions/checkout@'))?.with?.['ref'],
    ).toBe(callerRevision);
    const downloads = merge.steps.filter((step) =>
      step.uses?.startsWith('actions/download-artifact@'),
    );
    for (const [index, pass] of ['a', 'b'].entries()) {
      expect(downloads[index]?.if).toBe(pass === 'a' ? undefined : checkDeterminism);
      expect(downloads[index]?.with).toEqual({
        pattern: `visual-render-shard-${stem}-${pass}-[1-${SHARD_COUNT}]`,
        path: `\${{ runner.temp }}/visual-render-shards-${pass}`,
      });
      const step = merge.steps.find((step) => step.name === `Merge pass ${pass}`);
      expect(step?.if).toBe(pass === 'a' ? undefined : checkDeterminism);
      expect(step?.env).toEqual({
        RENDER_SHA: '${{ needs.plan.outputs.sha }}',
        RENDER_COMPONENTS: plannedComponents,
      });
      expect(step?.run).toBe(
        `${script} merge --in "$RUNNER_TEMP/visual-render-shards-${pass}" --out "$RUNNER_TEMP/visual-render-${pass}" --sha "$RENDER_SHA" --shard-total 6 --components "$RENDER_COMPONENTS"`,
      );
      const verification = {
        name: `Verify pass ${pass}`,
        ...(pass === 'b' ? { if: checkDeterminism } : {}),
        env: { RENDER_SHA: '${{ needs.plan.outputs.sha }}' },
        run: `${script} verify-run --in "$RUNNER_TEMP/visual-render-${pass}" --sha "$RENDER_SHA"`,
      };
      const verificationIndex = merge.steps.findIndex(({ name }) => name === verification.name);
      expect(verificationIndex).toBeGreaterThan(
        merge.steps.findIndex(({ name }) => name === step?.name),
      );
      expect(verificationIndex).toBeLessThan(
        merge.steps.findIndex(({ name }) => name === 'Compare passes'),
      );
      expect(merge.steps[verificationIndex]).toEqual(verification);
    }

    const compare = {
      name: 'Compare passes',
      if: checkDeterminism,
      run: `${script} compare-passes --a "$RUNNER_TEMP/visual-render-a" --b "$RUNNER_TEMP/visual-render-b"`,
    };
    expect(merge.steps).toContainEqual(compare);
    const upload = merge.steps.at(-1);
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@/u);
    expect(upload?.if).toBe('${{ inputs.publish }}');
    expect(upload?.with).toMatchObject({
      name: `visual-render-${stem}`,
      path: '${{ runner.temp }}/visual-render-a/',
      'if-no-files-found': 'error',
    });
    const uploads = Object.values(workflow.jobs).flatMap((job) =>
      job.steps.filter((step) => step.uses?.startsWith('actions/upload-artifact@')),
    );
    expect(uploads).toHaveLength(2);
    for (const step of uploads) expect(step.with?.['name']).toContain(stem);
  });
});
