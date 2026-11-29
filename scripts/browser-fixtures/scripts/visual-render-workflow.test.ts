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
const script = 'bun scripts/browser-fixtures/scripts/render-fixtures-ci.ts';
const stem = '${{ needs.plan.outputs.artifact_stem }}';
const checkDeterminism = "needs.plan.outputs.verify_determinism == 'true'";
const callerRevision = '${{ github.event.pull_request.head.sha || github.sha }}';

describe('the visual render workflow', () => {
  test('offers identical inputs for dispatch and reuse, and scopes the PR trigger to its own files', () => {
    const inputs = {
      ref: { type: 'string', default: '' },
      artifact_suffix: { type: 'string', default: '' },
      verify_determinism: { type: 'boolean', default: false },
    };
    expect(Object.keys(workflow.on).toSorted()).toEqual([
      'pull_request',
      'workflow_call',
      'workflow_dispatch',
    ]);
    expect(workflow.on['workflow_dispatch']).toMatchObject({ inputs });
    expect(workflow.on['workflow_call']).toEqual({ inputs });
    expect(workflow.on['pull_request']).toEqual({
      paths: [
        '.github/workflows/visual-render.yml',
        'scripts/browser-fixtures/scripts/render-fixtures-ci.ts',
        'scripts/browser-fixtures/scripts/shard-merge.ts',
        'scripts/browser-fixtures/scripts/visual-render-workflow.test.ts',
      ],
    });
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

  test('uses the PR head when there is no input ref and exports the full SHA', () => {
    const checkout = plan.steps.find((step) => step.uses?.startsWith('actions/checkout@'));
    expect(checkout?.with?.['ref']).toBe(
      '${{ inputs.ref || github.event.pull_request.head.sha || github.sha }}',
    );
    const planning = plan.steps.find((step) => step.id === 'plan');
    expect(planning?.run).toContain('sha="$(git rev-parse --verify HEAD)"');
    expect(planning?.run).toContain('printf \'sha=%s\\n\' "$sha"');
    expect(plan.outputs).toEqual({
      sha: '${{ steps.plan.outputs.sha }}',
      artifact_stem: '${{ steps.plan.outputs.artifact_stem }}',
      verify_determinism: '${{ steps.plan.outputs.verify_determinism }}',
      passes: '${{ steps.plan.outputs.passes }}',
    });
    expect(planning?.env?.['ARTIFACT_SUFFIX']).toBe('${{ inputs.artifact_suffix }}');
    expect(planning?.run).toContain('"$sha${ARTIFACT_SUFFIX:+-$ARTIFACT_SUFFIX}"');
    expect(planning?.env?.['VERIFY_DETERMINISM']).toBe(
      "${{ (github.event_name == 'pull_request' && toJSON(inputs.verify_determinism) != 'false') || inputs.verify_determinism || false }}",
    );
    expect(planning?.run).toContain(
      `passes='["a"]'
if [[ "$VERIFY_DETERMINISM" == true ]]; then
  passes='["a","b"]'
fi`,
    );
    expect(planning?.run).toContain('printf \'passes=%s\\n\' "$passes"');
    expect(planning?.run).toContain('} >> "$GITHUB_OUTPUT"');
  });

  test('renders six native arm64 shards per planned pass against the pinned source', () => {
    expect(REQUIRED_BASELINE_ARCHITECTURE).toBe('arm64');
    expect(render.needs).toBe('plan');
    expect(render['runs-on']).toBe('ubuntu-24.04-arm');
    expect(render.container).toBeUndefined();
    expect(render['timeout-minutes']).toBe(30);
    expect(render.strategy).toEqual({
      'fail-fast': false,
      matrix: {
        shard: Array.from({ length: SHARD_COUNT }, (_, index) => index + 1),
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
      run: `${script} render --shard=\${{ matrix.shard }}/${SHARD_COUNT} --out "$RUNNER_TEMP/visual-render-shard" --source-directory render-source`,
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
      expect(step?.env).toEqual({ RENDER_SHA: '${{ needs.plan.outputs.sha }}' });
      expect(step?.run).toBe(
        `${script} merge --in "$RUNNER_TEMP/visual-render-shards-${pass}" --out "$RUNNER_TEMP/visual-render-${pass}" --sha "$RENDER_SHA"`,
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
    expect(upload?.if).toBeUndefined();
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
