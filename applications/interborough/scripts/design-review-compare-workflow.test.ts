import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PNG } from 'pngjs';

import { runDesignCaptureDiff } from '../../../scripts/chef/design-capture-diff.ts';
import { parseArguments } from './design-review-capture.ts';
import { mergeShards } from './design-review-merge.ts';

type Step = {
  id?: string;
  if?: string;
  'working-directory'?: string;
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
const requestedRef = '${{ inputs.ref }}';
const plannedHead = '${{ needs.plan.outputs.head_sha }}';
const comparison = compare.jobs['compare'];
const diff = comparison?.steps?.find((step) => step.id === 'diff');

describe('design review workflow contract', () => {
  test('every reusable checkout and artifact uses the optional input', () => {
    expect(capture.on['workflow_call']?.inputs).toMatchObject({
      ref: { type: 'string', default: '' },
      artifact_suffix: { type: 'string', default: '' },
      archived_source: { type: 'boolean', default: false },
      specification: { type: 'string', default: '' },
    });
    expect(Object.keys(capture.on['workflow_dispatch']?.inputs ?? {})).toEqual([
      'grep',
      'scheme',
      'data',
    ]);
    const steps = stepsOf(capture);
    expect(
      steps.filter((step) => step.uses === checkout).map((step) => step.with?.['ref']),
    ).toEqual([requestedRef, requestedRef]);
    const names = steps
      .filter((step) => step.uses === upload || step.uses === download)
      .map((step) => step.with?.['name'] ?? step.with?.['pattern']);
    expect(names).toEqual([
      'design-review-capture-${{ github.run_id }}-${{ matrix.scheme }}-${{ matrix.shard }}${{ inputs.artifact_suffix }}',
      'design-review-capture-${{ github.run_id }}-{light,dark}-[1-6]${{ inputs.artifact_suffix }}',
      'design-review-capture-${{ github.run_id }}${{ inputs.artifact_suffix }}',
    ]);
  });

  test('only explicit calls and dispatches can name one specification and exact candidate SHA', () => {
    expect(Object.keys(compare.on)).toEqual(['workflow_dispatch', 'workflow_call']);
    for (const trigger of Object.values(compare.on)) {
      expect(Object.keys(trigger.inputs ?? {})).toEqual(['ref', 'specification', 'scheme', 'data']);
      expect(trigger.inputs).toMatchObject({
        ref: { type: 'string', required: true },
        specification: { type: 'string', required: true },
        scheme: { default: 'both' },
        data: { default: 'showcase' },
      });
    }
    const validation = compare.jobs['plan']?.steps?.[0]?.run;
    expect(validation).toContain('^[0-9a-f]{40}$');
    expect(validation).toContain(String.raw`^[a-z0-9-]+\.spec\.ts$`);
  });

  test('plans from the exact head and records sorted changed interface paths', () => {
    const plan = compare.jobs['plan'];
    expect(plan?.steps?.find((step) => step.uses === checkout)?.with).toMatchObject({
      ref: requestedRef,
      'fetch-depth': 0,
    });
    const revisions = plan?.steps?.find((step) => step.id === 'revisions');
    expect(revisions?.env?.['HEAD_SHA']).toBe(requestedRef);
    expect(revisions?.run).toContain('git merge-base origin/main "$HEAD_SHA"');
    expect(revisions?.run).toContain(
      'git diff --name-only -z --no-renames "$base_sha" "$HEAD_SHA"',
    );
    expect(revisions?.run).toContain('applications/interborough/src/{app,routes,views,styles}');
    expect(revisions?.run).toContain(':(glob)components/*/src/**');
    expect(revisions?.run).toContain('| sort');
    expect(revisions?.run).toContain('bun scripts/chef/evidence-plan.ts --base "$base_sha" --json');
    expect(revisions?.run).toContain('selectedSpecifications: [$specification]');
    expect(revisions?.run).toContain('echo "scope=$scope"');
  });

  test('both captures archive their verified checkout and apply the same selection', () => {
    const archive = stepsOf(capture).find((step) => step.id === 'source');
    expect(archive?.env).toEqual({
      ARCHIVED_SOURCE: '${{ inputs.archived_source }}',
      CAPTURE_REF: requestedRef,
    });
    const trustedGit = 'git -C "$GITHUB_WORKSPACE" -c "safe.directory=$GITHUB_WORKSPACE"';
    expect(archive?.run).toContain('[[ ! "$CAPTURE_REF" =~ ^[0-9a-f]{40}$ ]]');
    expect(archive?.run?.match(/^.*safe\.directory.*$/gm)).toEqual([
      '  source_sha=$(' + trustedGit + ' rev-parse HEAD)',
      '  ' + trustedGit + ' archive "$source_sha" | tar -xf - -C "$directory"',
    ]);
    expect(archive?.run).toContain(
      'source_sha=$(' +
        trustedGit +
        ' rev-parse HEAD)\n' +
        '  test "$source_sha" = "$CAPTURE_REF"\n' +
        '  directory="$RUNNER_TEMP/design-review-source"\n' +
        '  mkdir "$directory"\n' +
        '  ' +
        trustedGit +
        ' archive "$source_sha" | tar -xf - -C "$directory"',
    );
    expect(archive?.run).toContain(
      'git -C "$directory" rev-parse --git-dir 2>&1) ||\n' +
        '    [[ "$discovery" != \'fatal: not a git repository (or any of the parent directories): .git\' ]]; then\n' +
        '    echo "Render source archive must be outside a Git checkout: $discovery" >&2\n' +
        '    exit 1\n' +
        '  fi\n' +
        '  echo "sha=$source_sha" >> "$GITHUB_OUTPUT"',
    );
    expect(
      stepsOf(capture).find((step) => step.run?.includes('bun scripts/design-review-capture.ts'))?.[
        'working-directory'
      ],
    ).toBe("${{ format('{0}/applications/interborough', steps.source.outputs.directory) }}");

    for (const [job, ref] of [
      ['base', '${{ needs.plan.outputs.base_sha }}'],
      ['head', plannedHead],
    ] as const) {
      expect(compare.jobs[job]).toMatchObject({
        uses: reusable,
        needs: 'plan',
        with: {
          ref,
          artifact_suffix: `-${job}`,
          archived_source: true,
          specification: '${{ inputs.specification }}',
          scheme: '${{ inputs.scheme }}',
          data: '${{ inputs.data }}',
        },
      });
    }
  });

  test('compares the two artifacts and uploads the report directory on success or failure', () => {
    expect(comparison?.needs).toEqual(['plan', 'base', 'head']);
    expect(comparison?.steps?.find((step) => step.uses === checkout)?.with?.['ref']).toBe(
      plannedHead,
    );
    expect(
      comparison?.steps?.filter((step) => step.uses === download).map((step) => step.with),
    ).toEqual([
      { name: 'design-review-capture-${{ github.run_id }}-base', path: 'captures/base' },
      { name: 'design-review-capture-${{ github.run_id }}-head', path: 'captures/head' },
    ]);
    expect(diff?.env).toEqual({
      SCOPE: '${{ needs.plan.outputs.scope }}',
      INTERFACE_CHANGED: '${{ needs.plan.outputs.interface_changed }}',
    });
    expect(diff?.run).toContain("['bun', 'scripts/chef/design-capture-diff.ts', ...args]");
    expect(comparison).not.toHaveProperty('continue-on-error');
    expect(diff).not.toHaveProperty('continue-on-error');
    expect(comparison?.steps?.find((step) => step.uses === upload)).toMatchObject({
      if: "${{ !cancelled() && (steps.diff.outcome == 'success' || steps.diff.outcome == 'failure') }}",
      with: {
        name: 'design-review-compare-${{ github.run_id }}',
        path: 'design-review-compare/',
        'if-no-files-found': 'error',
      },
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
async function importWorkflowStep(source: string | undefined): Promise<unknown> {
  if (!source) throw new Error('Missing executable workflow step');
  return import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`);
}

const selection = /export function selectSpecification[\s\S]+?(?=\nJS\n)/.exec(
  captureCommand ?? '',
)?.[0];
const { selectSpecification, namedCaptureInvocation } = (await importWorkflowStep(selection)) as {
  selectSpecification(specifications: readonly string[], name: string): string;
  namedCaptureInvocation(
    command: readonly string[],
    variables: Record<string, string>,
    specifications: readonly string[],
    specification: string,
    sha: string,
    preparedBuild: string | undefined,
  ): { command: string[]; variables: Record<string, string> };
};

test('only a verified archive uses direct Playwright with the same filters and a fresh server', () => {
  expect(
    capture.jobs['capture']?.steps?.find((step) => step.run === captureCommand)?.env,
  ).toMatchObject({
    ARCHIVED_SHA: '${{ steps.source.outputs.sha }}',
  });
  expect(selection).toContain('slots.environment.INTERBOROUGH_E2E_BUILD_DIRECTORY');
  expect(selection).toContain('environment.run(invocation.command, invocation.variables)');
  const sha = 'a'.repeat(40);
  const specification = 'tests/e2e/schedules-list.spec.ts';
  const specifications = [specification, 'tests/e2e/agents.spec.ts'];
  const grep = String.raw`^chromium (?:[^/ ]+/)*schedules-list\.spec\.ts `;
  const launcher = ['bun', 'scripts/run-gated-browser-suite.ts', '--playwright-child'];
  const command = [...launcher, '--reporter=list,json', ...specifications, '--grep', grep];
  const filters = [
    '--reporter=list,json',
    '--grep',
    grep,
    String.raw`/\x74ests\/e2e\/schedules\x2dlist\.spec\.ts$`,
  ];
  const variables = {
    PLAYWRIGHT_JSON_OUTPUT_NAME: '/captures/playwright-light.json',
    INTERBOROUGH_DESIGN_REVIEW_CAPTURE: '/captures',
    INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME: 'light',
  };

  expect(
    namedCaptureInvocation(command, variables, specifications, specification, sha, undefined),
  ).toEqual({
    command: [
      'bun',
      '--bun',
      'playwright',
      'test',
      '--config',
      'playwright.config.ts',
      '--project=chromium',
      ...filters,
    ],
    variables: { ...variables, INTERBOROUGH_E2E_FRESH_SERVER: '1' },
  });
  expect(
    namedCaptureInvocation(command, variables, specifications, specification, '', '/prepared'),
  ).toEqual({ command: [...launcher, ...filters], variables });
  expect(() =>
    namedCaptureInvocation(command, variables, specifications, specification, sha, '/prepared'),
  ).toThrow('Archived capture cannot use INTERBOROUGH_E2E_BUILD_DIRECTORY');
  expect(() =>
    namedCaptureInvocation(command, variables, specifications, specification, 'main', undefined),
  ).toThrow('Expected a verified archive SHA');
  expect(() =>
    namedCaptureInvocation(
      ['bun', 'other.ts'],
      variables,
      specifications,
      specification,
      sha,
      undefined,
    ),
  ).toThrow('Unexpected browser launcher for archived capture');
});

test('resolves the exact specification against the requested data', () => {
  const showcase = parseArguments(['--data', 'showcase']);
  const stress = parseArguments(['--data', 'stress']);
  if (typeof showcase === 'string' || typeof stress === 'string') throw new Error('Invalid plan');
  expect(selectSpecification(showcase.specifications, 'schedules-list.spec.ts')).toBe(
    'tests/e2e/schedules-list.spec.ts',
  );
  expect(selectSpecification(showcase.specifications, 'pending-review.spec.ts')).toBe(
    'tests/panels/pending-review.spec.ts',
  );
  expect(selectSpecification(stress.specifications, 'responsive.spec.ts')).toBe(
    'tests/e2e/responsive.spec.ts',
  );
  expect(() => selectSpecification(stress.specifications, 'schedules-list.spec.ts')).toThrow(
    'unavailable',
  );
  expect(() =>
    selectSpecification(
      ['tests/e2e/shared.spec.ts', 'tests/panels/shared.spec.ts'],
      'shared.spec.ts',
    ),
  ).toThrow('ambiguous');
  for (const name of ['', '.*', 'schedules-list.spec.ts|responsive.spec.ts', 'unknown.spec.ts']) {
    expect(() => selectSpecification(showcase.specifications, name)).toThrow('unavailable');
  }
});

const scope = {
  beforeSha: 'a'.repeat(40),
  afterSha: 'b'.repeat(40),
  selectedSpecifications: ['applications/interborough/tests/e2e/schedules-list.spec.ts'],
  fixtureComponentSlugs: [],
  scheme: 'light',
  data: 'showcase',
  sourceMode: 'archive',
  changedInterfacePaths: [] as string[],
};
const { diffAndCrop } = (await importWorkflowStep(
  /<<'JS'\n([\s\S]+)\nJS\n/.exec(diff?.run ?? '')?.[1],
)) as {
  diffAndCrop(
    run: (args: readonly string[]) => Promise<number>,
    comparisonScope: typeof scope,
    interfaceChanged: string,
    before: string,
    after: string,
    out: string,
  ): Promise<number>;
};

const mergeCommand = capture.jobs['merge']?.steps?.find((step) =>
  step.run?.includes('export async function mergeSourceReceipts'),
)?.run;
const { mergeSourceReceipts } = (await importWorkflowStep(
  /export async function mergeSourceReceipts[\s\S]+?(?=\nJS\n)/.exec(mergeCommand ?? '')?.[0],
)) as {
  mergeSourceReceipts(
    workspace: string,
    sha: string,
    schemes: string[],
    data: string,
  ): Promise<void>;
};

test('the merge forwards only receipts from the shards with images', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'design-review-render-'));
  const out = join(workspace, 'design-review-merged');
  const receipt = {
    sha: scope.beforeSha,
    sourceMode: scope.sourceMode,
    specification: 'applications/interborough/tests/panels/schedules-list.spec.ts',
    scheme: scope.scheme,
    data: scope.data,
  };
  try {
    await Bun.write(
      join(out, 'summary.json'),
      JSON.stringify({
        clean: true,
        shards: [
          { name: 'capture-light-1', captures: 0 },
          { name: 'capture-light-2', captures: 1 },
        ],
      }),
    );
    const shardReceipt = join(workspace, 'shards', 'capture-light-2', 'capture-source.json');
    const mergedReceipt = join(out, 'capture-source.json');
    expect(
      await throwingRejectionOf(
        mergeSourceReceipts(workspace, receipt.sha, ['light'], receipt.data),
      ),
    ).toThrow('Missing archived render receipt from capture-light-2');
    expect(await Bun.file(mergedReceipt).exists()).toBe(false);
    await Bun.write(shardReceipt, JSON.stringify(receipt));
    await mergeSourceReceipts(workspace, receipt.sha, ['light'], receipt.data);
    expect(await Bun.file(mergedReceipt).json()).toEqual([receipt]);
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test.each([
  'identical',
  'strict difference',
  'interface change',
  'field mismatch',
  'bad receipt',
  'moved specification',
  'missing scheme',
  'bad report',
] as const)('comparison preserves the outcome and evidence for %s', async (scenario) => {
  const root = await mkdtemp(join(tmpdir(), 'design-review-compare-'));
  const before = join(root, 'base');
  const after = join(root, 'head');
  const out = join(root, 'report');
  const viewport = 'screens/schedules.png';
  const interfaceChanged = scenario === 'interface change';
  const pixelsChanged = scenario === 'strict difference' || interfaceChanged;
  const plannedScope = {
    ...scope,
    changedInterfacePaths: interfaceChanged ? ['components/cinder/src/button.css'] : [],
  };
  try {
    for (const [directory, sha] of [
      [before, scope.beforeSha],
      [after, scope.afterSha],
    ] as const) {
      const png = new PNG({ width: 1, height: 1 });
      png.data.fill(directory === after && pixelsChanged ? 255 : 0);
      await Bun.write(join(directory, viewport), PNG.sync.write(png));
      await Bun.write(
        join(directory, 'manifest.jsonl'),
        JSON.stringify({
          viewport,
          width: 1,
          colorScheme: 'light',
          source: 'schedules-list.spec.ts',
          ...(directory === after && scenario === 'field mismatch' ? { newField: true } : {}),
        }),
      );
      await Bun.write(
        join(directory, 'capture-source.json'),
        JSON.stringify(
          directory === after && scenario === 'missing scheme'
            ? []
            : [
                {
                  sha: directory === after && scenario === 'bad receipt' ? scope.beforeSha : sha,
                  sourceMode: scope.sourceMode,
                  specification:
                    directory === before && scenario === 'moved specification'
                      ? 'applications/interborough/tests/panels/schedules-list.spec.ts'
                      : scope.selectedSpecifications[0],
                  scheme: scope.scheme,
                  data: scope.data,
                },
              ],
        ),
      );
    }
    const diagnostics: string[] = [];
    const report = Bun.file(join(out, 'diff-report.json'));
    const review = Bun.file(join(out, 'review-input.json'));
    const run = async (args: readonly string[]) => {
      const status = await runDesignCaptureDiff(args, (message) => diagnostics.push(message));
      if (args[0] !== 'crop' && scenario === 'bad report') await Bun.write(report, '{');
      return status;
    };
    const rejection =
      scenario === 'bad receipt'
        ? 'capture receipt does not match sha'
        : scenario === 'moved specification'
          ? 'capture receipt does not match specification'
          : scenario === 'missing scheme'
            ? 'did not record every planned scheme'
            : undefined;
    const comparison = diffAndCrop(
      rejection
        ? async () => {
            throw new Error('Pixel diff must not run before receipt validation');
          }
        : run,
      plannedScope,
      String(interfaceChanged),
      before,
      after,
      out,
    );
    if (rejection) {
      expect(await throwingRejectionOf(comparison)).toThrow(rejection);
    } else {
      expect(await comparison).toBe(scenario === 'identical' || interfaceChanged ? 0 : 1);
    }

    if (rejection || scenario === 'field mismatch') {
      expect(await report.exists()).toBe(false);
      expect(await review.exists()).toBe(false);
      if (scenario === 'field mismatch') {
        expect(diagnostics.join('')).toContain('After only: newField');
      }
      expect(await Bun.file(join(out, 'scope.json')).json()).toMatchObject(plannedScope);
    } else if (scenario === 'bad report') {
      expect(await review.exists()).toBe(false);
      expect(diagnostics.join('')).toContain('diff-report.json');
    } else {
      expect(await Bun.file(join(out, 'scope.json')).json()).toMatchObject({
        ...plannedScope,
        renders: {
          before: [{ sha: scope.beforeSha, specification: scope.selectedSpecifications[0] }],
          after: [{ sha: scope.afterSha, specification: scope.selectedSpecifications[0] }],
        },
      });
      expect(await report.json()).toMatchObject({
        beforeSha: scope.beforeSha,
        afterSha: scope.afterSha,
        counts: {
          changed: Number(pixelsChanged),
          unchanged: Number(!pixelsChanged),
          added: 0,
          removed: 0,
          resized: 0,
        },
      });
      expect(await review.json()).toMatchObject({
        autoPass: !pixelsChanged,
        screens: pixelsChanged ? [{ status: 'changed', viewport }] : [],
      });
      if (pixelsChanged) {
        expect(await Bun.file(join(out, 'changed/schedules/diff.png')).exists()).toBe(true);
      }
      if (scenario === 'strict difference') expect(diagnostics.join('')).toContain(viewport);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

const evidenceCheck = /bun - "\$status" <<'JS'\n([\s\S]+)\nJS\n/.exec(captureCommand ?? '')?.[1];
const { checkFilteredShard } = (await importWorkflowStep(evidenceCheck)) as {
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
    const populated = JSON.stringify({
      ...summary,
      captures: 1,
      clean: true,
      runs: [{ ...run, exitCode: 0 }],
    });
    const successful = JSON.stringify({
      ...report,
      suites: [{}],
      errors: [],
      stats: { ...report.stats, expected: 1 },
    });
    expect(checkFilteredShard(0, 'light', grep, populated, successful)).toMatchObject({
      captures: 1,
    });
    for (const text of [undefined, '{', JSON.stringify(report)]) {
      expect(checkFilteredShard(0, 'light', grep, populated, text)).toBeUndefined();
    }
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
