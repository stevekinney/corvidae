import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { SHOWCASE_SPECIFICATION_PATHS } from './design-review-capture.ts';
import { mergeShards } from './design-review-merge.ts';

type Step = {
  id?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
};

type Job = {
  steps?: Step[];
  uses?: string;
  with?: Record<string, unknown>;
  needs?: string | string[];
  'continue-on-error'?: unknown;
};

async function readWorkflow(name: string) {
  return Bun.YAML.parse(
    await Bun.file(new URL(`../../../.github/workflows/${name}.yml`, import.meta.url)).text(),
  ) as {
    on: Record<string, { inputs?: Record<string, unknown>; paths?: string[] }>;
    permissions: Record<string, string>;
    jobs: Record<string, Job>;
  };
}

const capture = await readWorkflow('design-review-capture');
const compare = await readWorkflow('design-review-compare');
const stepsOf = (workflow: typeof capture) =>
  Object.values(workflow.jobs).flatMap((job) => job.steps ?? []);
const checkout = 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1';
const setupBun = 'oven-sh/setup-bun@0c5077e51419868618aeaa5fe8019c62421857d6';
const upload = 'actions/upload-artifact@cf430e030ddbb5b0abf93d22962f4752f3646cd9';
const download = 'actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333';
const reusable = './.github/workflows/design-review-capture.yml';
const head = '${{ github.event.pull_request.head.sha || github.sha }}';

describe('design review workflow contract', () => {
  test('every reusable checkout and artifact uses the optional input', () => {
    expect(capture.on['workflow_call']?.inputs).toMatchObject({
      ref: { type: 'string', default: '' },
      artifact_suffix: { type: 'string', default: '' },
    });
    const steps = stepsOf(capture);
    expect(
      steps.filter((step) => step.uses === checkout).map((step) => step.with?.['ref']),
    ).toEqual(['${{ inputs.ref }}', '${{ inputs.ref }}']);
    const names = steps
      .filter((step) => step.uses === upload || step.uses === download)
      .map((step) => step.with?.['name'] ?? step.with?.['pattern']);
    expect(names).toEqual([
      'design-review-capture-${{ github.run_id }}-${{ matrix.scheme }}-${{ matrix.shard }}${{ inputs.artifact_suffix }}',
      'design-review-capture-${{ github.run_id }}-{light,dark}-[1-6]${{ inputs.artifact_suffix }}',
      'design-review-capture-${{ github.run_id }}${{ inputs.artifact_suffix }}',
    ]);
  });

  test('dispatch matches capture inputs and pull requests use one showcase specification', () => {
    const dispatch = capture.on['workflow_dispatch'];
    if (!dispatch) throw new Error('Missing capture dispatch trigger');
    expect(compare.on).toEqual({
      workflow_dispatch: dispatch,
      pull_request: {
        paths: [
          '.github/workflows/design-review-compare.yml',
          '.github/workflows/design-review-capture.yml',
          'scripts/chef/design-capture-diff.ts',
          'applications/interborough/scripts/design-review-compare-workflow.test.ts',
        ],
      },
    });
    const selection = compare.jobs['plan']?.steps?.find((step) => step.id === 'selection');
    expect(selection?.env).toEqual({
      CAPTURE_GREP:
        "${{ github.event_name == 'pull_request' && 'schedules-list.spec.ts' || inputs.grep }}",
      CAPTURE_SCHEME: "${{ github.event_name == 'pull_request' && 'light' || inputs.scheme }}",
      CAPTURE_DATA: "${{ github.event_name == 'pull_request' && 'showcase' || inputs.data }}",
    });
    expect(SHOWCASE_SPECIFICATION_PATHS).toContain('tests/e2e/schedules-list.spec.ts');
  });

  test('plans on the exact head and passes distinct revision artifacts into comparison', () => {
    const plan = compare.jobs['plan'];
    expect(plan?.steps?.find((step) => step.uses === checkout)?.with).toMatchObject({
      ref: head,
      'fetch-depth': 0,
    });
    for (const step of stepsOf(compare).filter((step) => step.uses === checkout)) {
      expect(step.with?.['ref']).toBe(head);
    }
    const revisions = plan?.steps?.find((step) => step.id === 'revisions');
    expect(revisions?.env?.['HEAD_SHA']).toBe(head);
    expect(revisions?.run).toContain('git merge-base origin/main "$HEAD_SHA"');
    expect(revisions?.run).toContain('applications/interborough/src/{app,routes,views,styles}');
    expect(revisions?.run).toContain(':(glob)components/*/src/**');

    for (const [job, ref] of [
      ['base', '${{ needs.plan.outputs.base_sha }}'],
      ['head', head],
    ] as const) {
      expect(compare.jobs[job]).toMatchObject({
        uses: reusable,
        needs: 'plan',
        with: {
          ref,
          artifact_suffix: `-${job}`,
          grep: '${{ needs.plan.outputs.grep }}',
          scheme: '${{ needs.plan.outputs.scheme }}',
          data: '${{ needs.plan.outputs.data }}',
        },
      });
    }
    const comparison = compare.jobs['compare'];
    expect(comparison?.needs).toEqual(['plan', 'base', 'head']);
    expect(
      comparison?.steps?.filter((step) => step.uses === download).map((step) => step.with),
    ).toEqual([
      { name: 'design-review-capture-${{ github.run_id }}-base', path: 'captures/base' },
      { name: 'design-review-capture-${{ github.run_id }}-head', path: 'captures/head' },
    ]);
    const diff = comparison?.steps?.find((step) => step.run?.includes('design-capture-diff.ts'));
    expect(diff?.env).toEqual({
      BASE_SHA: '${{ needs.plan.outputs.base_sha }}',
      HEAD_SHA: '${{ needs.plan.outputs.head_sha }}',
      INTERFACE_CHANGED: '${{ needs.plan.outputs.interface_changed }}',
    });
    expect(diff?.run).toContain('false) identical=(--require-identical)');
    expect(diff?.run).toContain(
      'bun scripts/chef/design-capture-diff.ts "${arguments[@]}" "${identical[@]}"\nbun scripts/chef/design-capture-diff.ts crop',
    );
    expect(comparison).not.toHaveProperty('continue-on-error');
    expect(diff).not.toHaveProperty('continue-on-error');
    expect(comparison?.steps?.find((step) => step.uses === upload)?.with).toMatchObject({
      name: 'design-review-compare-${{ github.run_id }}',
      path: 'design-review-compare/diff-report.json\ndesign-review-compare/review-input.json\ndesign-review-compare/changed/\n',
    });
  });

  test('uses read permissions and the existing action pins', () => {
    expect(compare.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(capture.permissions).toEqual({ contents: 'read' });
    for (const workflow of [capture, compare]) {
      const actions = stepsOf(workflow).flatMap((step) => (step.uses ? [step.uses] : []));
      expect(new Set(actions)).toEqual(new Set([checkout, setupBun, upload, download]));
    }
    expect(Object.values(compare.jobs).flatMap((job) => (job.uses ? [job.uses] : []))).toEqual([
      reusable,
      reusable,
    ]);
  });
});

// Import the same inline check the reusable workflow runs even on an older base checkout.
const captureCommand = capture.jobs['capture']?.steps?.find((step) =>
  step.run?.includes('bun scripts/design-review-capture.ts'),
)?.run;
const evidenceCheck = /bun - "\$status" <<'JS'\n([\s\S]+)\nJS\n/.exec(captureCommand ?? '')?.[1];
if (!evidenceCheck) throw new Error('Missing filtered shard evidence check');
const { checkFilteredShard } = (await import(
  `data:text/javascript;base64,${Buffer.from(evidenceCheck).toString('base64')}`
)) as {
  checkFilteredShard(
    status: number,
    scheme: string,
    grep: string,
    summaryText: string | undefined,
    reportText: string | undefined,
  ): { clean: boolean; captures: number; runs: unknown[] } | undefined;
};

describe('filtered capture evidence', () => {
  const grep = 'schedules-list.spec.ts';
  const run = { scheme: 'light', exitCode: 1, ranNothing: [] };
  const summary = { grep, captures: 0, runs: [run], clean: false };
  const report = {
    suites: [],
    errors: [{ message: 'Error: No tests found.\nMake sure that arguments match test files.' }],
    stats: { expected: 0, skipped: 0, unexpected: 0, flaky: 0 },
  };

  test('accepts only the verified empty Playwright result regardless of whether capture masked exit 1', () => {
    for (const status of [0, 1]) {
      expect(
        checkFilteredShard(status, 'light', grep, JSON.stringify(summary), JSON.stringify(report)),
      ).toEqual({ ...summary, clean: true });
    }
    expect(
      checkFilteredShard(2, 'light', grep, JSON.stringify(summary), JSON.stringify(report)),
    ).toBeUndefined();
    expect(
      checkFilteredShard(0, 'dark', grep, JSON.stringify(summary), JSON.stringify(report)),
    ).toBeUndefined();
    expect(
      checkFilteredShard(0, 'light', '', JSON.stringify(summary), JSON.stringify(report)),
    ).toBeUndefined();
  });

  test('recognizes a successful planner skip before Playwright started', () => {
    const skip = JSON.stringify({ ...summary, runs: [], clean: true });
    expect(checkFilteredShard(0, 'light', grep, skip, undefined)).toEqual({
      ...summary,
      runs: [],
      clean: true,
    });
    expect(checkFilteredShard(1, 'light', grep, skip, undefined)).toBeUndefined();
    expect(checkFilteredShard(0, 'light', grep, skip, '{')).toBeUndefined();
  });

  test('rejects assertion and collection failures even when capture returned success', () => {
    for (const captures of [0, 1]) {
      const assertion = {
        ...report,
        suites: [{}],
        errors: [],
        stats: { ...report.stats, unexpected: 1 },
      };
      expect(
        checkFilteredShard(
          0,
          'light',
          grep,
          JSON.stringify({ ...summary, captures }),
          JSON.stringify(assertion),
        ),
      ).toBeUndefined();
    }
    for (const errors of [
      [{ message: 'ReferenceError: setup failed' }],
      [{ message: 'ReferenceError: setup failed' }, ...report.errors],
    ]) {
      expect(
        checkFilteredShard(
          0,
          'light',
          grep,
          JSON.stringify(summary),
          JSON.stringify({ ...report, errors }),
        ),
      ).toBeUndefined();
    }
  });

  test('rejects missing, malformed or inconsistent evidence', () => {
    for (const text of [
      undefined,
      '{',
      JSON.stringify({ ...report, stats: {} }),
      JSON.stringify({ ...report, errors: [] }),
      JSON.stringify({ ...report, suites: [{}] }),
    ]) {
      expect(checkFilteredShard(0, 'light', grep, JSON.stringify(summary), text)).toBeUndefined();
    }
    for (const text of [
      undefined,
      '{',
      JSON.stringify({ ...summary, runs: [run, run] }),
      JSON.stringify({ ...summary, runs: [{ ...run, exitCode: 0 }] }),
      JSON.stringify({ ...summary, runs: [{ ...run, ranNothing: [grep] }] }),
    ]) {
      expect(checkFilteredShard(0, 'light', grep, text, JSON.stringify(report))).toBeUndefined();
    }
  });

  test('the merge rejects a run where even the verified empty shard has no captures', async () => {
    const root = await mkdtemp(join(tmpdir(), 'design-review-compare-'));
    try {
      const shardsDirectory = join(root, 'shards');
      const shard = join(shardsDirectory, 'capture-light-1');
      const checked = checkFilteredShard(
        1,
        'light',
        grep,
        JSON.stringify(summary),
        JSON.stringify(report),
      );
      expect(checked).toEqual({ ...summary, clean: true });
      await Bun.write(join(shard, 'summary.json'), JSON.stringify(checked));
      await writeFile(join(shard, 'playwright-light.json'), JSON.stringify(report));
      const result = await mergeShards({
        shardsDirectory,
        out: join(root, 'merged'),
        schemes: ['light'],
        shardCount: 1,
      });
      expect(result.problems).toEqual(['no capture was written by any shard']);

      const populated = join(shardsDirectory, 'capture-light-2');
      await Bun.write(
        join(populated, 'summary.json'),
        JSON.stringify({ captures: 1, clean: true }),
      );
      await Bun.write(
        join(populated, 'manifest.jsonl'),
        JSON.stringify({
          source: grep,
          route: '/schedules',
          state: 'ready',
          width: 1280,
          colorScheme: 'light',
          viewport: 'screens/schedules.png',
        }),
      );
      await Bun.write(join(populated, 'screens/schedules.png'), 'fixture');
      const merged = await mergeShards({
        shardsDirectory,
        out: join(root, 'merged-with-capture'),
        schemes: ['light'],
        shardCount: 2,
      });
      expect(merged).toMatchObject({ captures: 1, problems: [], clean: true });
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
