import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { PNG } from 'pngjs';

import { runDesignCaptureDiff } from '../../../scripts/chef/design-capture-diff.ts';
import { parseArguments } from './design-review-capture.ts';
import { captureGrep } from './design-review-case-check.ts';
import { mergeShards } from './design-review-merge.ts';

type Step = {
  id?: string;
  if?: string;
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
  container?: { image: string };
  strategy?: { matrix: Record<string, string> };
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
const pairedCapture = capture.jobs['capture'];
const diff = comparison?.steps?.find((step) => step.id === 'diff');

describe('design review workflow contract', () => {
  test('every reusable checkout and artifact uses the optional input', () => {
    expect(capture.on['workflow_call']?.inputs).toMatchObject({
      ref: { type: 'string', default: '' },
      artifact_suffix: { type: 'string', default: '' },
      base_ref: { type: 'string', default: '' },
      archived_source: { type: 'boolean', default: false },
      specification: { type: 'string', default: '' },
      case: { type: 'string', default: '' },
    });
    expect(Object.keys(capture.on['workflow_dispatch']?.inputs ?? {})).toEqual([
      'grep',
      'specification',
      'case',
      'scheme',
      'data',
    ]);
    const steps = stepsOf(capture);
    expect(
      steps.filter((step) => step.uses === checkout).map((step) => step.with?.['ref']),
    ).toEqual([requestedRef, requestedRef, requestedRef]);
    const names = steps
      .filter((step) => step.uses === upload || step.uses === download)
      .map((step) => step.with?.['name'] ?? step.with?.['pattern']);
    const lightShard =
      'design-review-capture-${{ github.run_id }}${{ matrix.arm }}-light-1${{ inputs.artifact_suffix }}';
    const darkShard =
      'design-review-capture-${{ github.run_id }}${{ matrix.arm }}-dark-1${{ inputs.artifact_suffix }}';
    const standalonePattern =
      'design-review-capture-${{ github.run_id }}${{ matrix.arm }}-{light,dark}-[1-6]${{ inputs.artifact_suffix }}';
    const plannedShard = '${{ fromJSON(needs.plan.outputs.shards)[0] }}';
    const namedLight = `design-review-capture-\${{ github.run_id }}-light-${plannedShard}\${{ inputs.artifact_suffix }}`;
    const namedDark = `design-review-capture-\${{ github.run_id }}-dark-${plannedShard}\${{ inputs.artifact_suffix }}`;
    expect(names).toEqual([
      'design-review-capture-${{ github.run_id }}-${{ matrix.scheme }}-${{ matrix.shard }}${{ inputs.artifact_suffix }}',
      'design-review-capture-${{ github.run_id }}-base-${{ matrix.scheme }}-1${{ inputs.artifact_suffix }}',
      'design-review-capture-${{ github.run_id }}-head-${{ matrix.scheme }}-1${{ inputs.artifact_suffix }}',
      lightShard,
      darkShard,
      namedLight,
      namedDark,
      standalonePattern,
      'design-review-capture-${{ github.run_id }}${{ matrix.arm }}${{ inputs.artifact_suffix }}',
    ]);
    const mergeDownloads =
      capture.jobs['merge']?.steps?.filter((step) => step.uses === download) ?? [];
    expect(mergeDownloads.map((step) => ({ if: step.if, with: step.with }))).toEqual([
      {
        if: "${{ inputs.base_ref != '' && (inputs.scheme == 'light' || inputs.scheme == 'both') }}",
        with: { name: lightShard, path: `shards/${lightShard}` },
      },
      {
        if: "${{ inputs.base_ref != '' && (inputs.scheme == 'dark' || inputs.scheme == 'both') }}",
        with: { name: darkShard, path: `shards/${darkShard}` },
      },
      {
        if: "${{ inputs.base_ref == '' && inputs.specification != '' && (inputs.scheme == 'light' || inputs.scheme == 'both') }}",
        with: { name: namedLight, path: `shards/${namedLight}` },
      },
      {
        if: "${{ inputs.base_ref == '' && inputs.specification != '' && (inputs.scheme == 'dark' || inputs.scheme == 'both') }}",
        with: { name: namedDark, path: `shards/${namedDark}` },
      },
      {
        if: "${{ inputs.base_ref == '' && inputs.specification == '' }}",
        with: { pattern: standalonePattern, path: 'shards' },
      },
    ]);
  });

  test('only explicit calls and dispatches can name one specification and exact candidate SHA', () => {
    expect(Object.keys(compare.on)).toEqual(['workflow_dispatch', 'workflow_call']);
    for (const trigger of Object.values(compare.on)) {
      expect(Object.keys(trigger.inputs ?? {})).toEqual([
        'ref',
        'specification',
        'case',
        'scheme',
        'data',
      ]);
      expect(trigger.inputs).toMatchObject({
        ref: { type: 'string', required: true },
        specification: { type: 'string', required: true },
        case: { type: 'string', required: false, default: '' },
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

  test('renders both exact archives sequentially in one Playwright job per scheme', () => {
    expect(compare.jobs['capture']).toMatchObject({
      uses: reusable,
      needs: ['plan', 'case'],
      with: {
        base_ref: '${{ needs.plan.outputs.base_sha }}',
        ref: plannedHead,
        archived_source: true,
        specification: '${{ inputs.specification }}',
        case: '${{ inputs.case }}',
        scheme: '${{ inputs.scheme }}',
        data: '${{ inputs.data }}',
      },
    });
    expect(pairedCapture?.container?.image).toBe('mcr.microsoft.com/playwright:v1.63.0-jammy');
    expect(pairedCapture?.strategy?.matrix).toEqual({
      scheme: '${{ fromJSON(needs.plan.outputs.schemes) }}',
      shard: '${{ fromJSON(needs.plan.outputs.shards) }}',
    });
    expect(capture.jobs['plan']?.steps?.find((step) => step.id === 'schemes')?.run).toContain(
      "echo 'shards=[1]'",
    );
    expect(pairedCapture?.steps?.find((step) => step.uses === checkout)?.with).toMatchObject({
      ref: requestedRef,
      'fetch-depth': "${{ inputs.base_ref != '' && '0' || '1' }}",
    });
    const archive = pairedCapture?.steps?.find((step) => step.id === 'source');
    expect(archive?.env).toEqual({
      ARCHIVED_SOURCE: '${{ inputs.archived_source }}',
      CAPTURE_REF: requestedRef,
      BASE_REF: '${{ inputs.base_ref }}',
    });
    expect(archive?.run).toContain('test "$("${repository[@]}" rev-parse HEAD)" = "$CAPTURE_REF"');
    expect(archive?.run).toContain('test "$sha" = "$requested"');
    expect(archive?.run).toContain('archive "$sha" | tar -xf - -C "$directory"');
    expect(archive?.run).toContain('git -C "$directory" rev-parse --git-dir');
    expect(archive?.run).toContain('archive "$BASE_REF" "$directory/base"');
    expect(archive?.run).toContain('archive "$CAPTURE_REF" "$directory/head"');

    expect(pairedCapture?.steps).toContainEqual(
      expect.objectContaining({
        run: 'bun install --frozen-lockfile',
        'working-directory': '${{ steps.source.outputs.directory }}',
      }),
    );
    const render = pairedCapture?.steps?.find((step) => step.run?.includes('render()'));
    expect(render?.env).toMatchObject({
      CAPTURE_SCHEME: '${{ matrix.scheme }}',
      CAPTURE_DATA: '${{ inputs.data }}',
      CAPTURE_SPECIFICATION: '${{ inputs.specification }}',
      CAPTURE_CASE: '${{ inputs.case }}',
      HEAD_SOURCE: '${{ steps.source.outputs.directory }}',
      HEAD_SHA: '${{ steps.source.outputs.sha }}',
      BASE_SOURCE: '${{ steps.source.outputs.base_directory }}',
      BASE_SHA: '${{ steps.source.outputs.base_sha }}',
    });
    expect(render?.run).toContain('cd "$1/applications/interborough"');
    expect(render?.run).toContain(
      '(cd "$BASE_SOURCE" && bun install --frozen-lockfile)\n' +
        '  render "$BASE_SOURCE" "$BASE_SHA" -base \'\'\n' +
        '  render "$HEAD_SOURCE" "$HEAD_SHA" -head \'\'',
    );
    expect(render?.run).toContain('const shard = index ? parseArguments(');
    expect(capture.jobs['merge']?.strategy?.matrix).toEqual({
      arm: '${{ fromJSON(needs.plan.outputs.arms) }}',
    });
    expect(
      pairedCapture?.steps
        ?.filter((step) => step.uses === upload)
        .slice(1)
        .map((step) => step.with?.['path']),
    ).toEqual(['design-review-capture-base/', 'design-review-capture-head/']);
  });

  test('compares the two artifacts and uploads the report directory on success or failure', () => {
    expect(comparison?.needs).toEqual(['plan', 'capture']);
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
const { selectSpecification, namedCaptureInvocation, writeArchiveConfiguration } =
  (await importWorkflowStep(selection)) as {
    selectSpecification(specifications: readonly string[], name: string): string;
    writeArchiveConfiguration(directory: string): Promise<void>;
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
  expect(captureCommand).toContain('export ARCHIVED_SHA="$2"');
  expect(selection).toContain('process.env.INTERBOROUGH_E2E_BUILD_DIRECTORY');
  expect(selection).not.toContain('host-slots');
  expect(selection).toMatch(
    /if \(sha\) await writeArchiveConfiguration\('\.'\);\s+const exitCode = await environment\.run\(invocation\.command, invocation\.variables\);/,
  );
  expect(selection).toContain("sha, sourceMode: 'archive', chromiumRasterizationFlag");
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
      'playwright.design-review-archive.config.ts',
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

test.each([true, false])(
  'the archive wrapper keeps the original settings with project launch options present = %s',
  async (hasProjectLaunchOptions) => {
    const directory = await mkdtemp(join(tmpdir(), 'design-review-archive-config-'));
    const original = {
      testDir: './tests',
      webServer: { command: 'bun tests/e2e/server.ts' },
      use: { launchOptions: { args: ['--inherited'], slowMo: 5 } },
      projects: [
        {
          name: 'chromium',
          use: {
            viewport: { width: 1280, height: 720 },
            ...(hasProjectLaunchOptions
              ? { launchOptions: { args: ['--project-option'], chromiumSandbox: true } }
              : {}),
          },
        },
        { name: 'other', use: { launchOptions: { args: ['--other'] } } },
      ],
    };
    const [, other] = original.projects;
    const [chromium] = original.projects;
    const launchOptions = chromium?.use.launchOptions ?? original.use.launchOptions;
    const wrapper = join(directory, 'playwright.design-review-archive.config.ts');
    try {
      await writeFile(
        join(directory, 'playwright.config.ts'),
        `export default ${JSON.stringify(original)};`,
      );
      await writeArchiveConfiguration(directory);
      const module = await import(wrapper);
      const configuration: unknown = module.default;
      expect(configuration).toEqual({
        ...original,
        projects: [
          {
            ...chromium,
            use: {
              ...chromium?.use,
              launchOptions: {
                ...launchOptions,
                args: [...launchOptions.args, '--disable-gpu-rasterization'],
              },
            },
          },
          other,
        ],
      });
      expect(await throwingRejectionOf(writeArchiveConfiguration(directory))).toThrow('EEXIST');
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  },
);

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

const caseCheck = compare.jobs['case'];

describe('a named case in a hosted comparison', () => {
  test('the same anchored title, data, scheme and options reach both pinned capture arms and their receipts', () => {
    // One call carries one title, and the paired job renders both archives from the same variables.
    expect(compare.jobs['capture']?.with).toMatchObject({
      case: '${{ inputs.case }}',
      scheme: '${{ inputs.scheme }}',
      data: '${{ inputs.data }}',
      specification: '${{ inputs.specification }}',
    });
    const render = pairedCapture?.steps?.find((step) => step.run?.includes('render()'));
    expect(render?.env?.['CAPTURE_CASE']).toBe('${{ inputs.case }}');
    const run = render?.run ?? '';
    // The pattern is built once per render from the shared inputs, then used for base and head.
    expect(run.match(/CAPTURE_GREP\+=/g)).toHaveLength(1);
    expect(run).toContain('RegExp.escape(process.env.CAPTURE_CASE)');
    expect(run).toContain('case: process.env.CAPTURE_CASE || null,');
    expect(run).toContain('render "$BASE_SOURCE" "$BASE_SHA" -base');
    expect(run).toContain('render "$HEAD_SOURCE" "$HEAD_SHA" -head');
    // That pattern is the one the planner lists with: same file prefix, title anchored last.
    const title = "a (b) [c] it's $x - /z";
    const built = new RegExp(
      String.raw`^chromium (?:[^/ ]+/)*file\.spec\.ts ` + '(?:.* )?' + RegExp.escape(title) + '$',
    );
    const listed = new RegExp(captureGrep('file.spec.ts', title));
    for (const candidate of [
      `chromium e2e/file.spec.ts ${title}`,
      `chromium e2e/file.spec.ts Group ${title}`,
      `chromium e2e/file.spec.ts Group x${title}`,
      `chromium e2e/file.spec.ts ${title} more`,
    ]) {
      expect(built.test(candidate)).toBe(listed.test(candidate));
    }
    expect(compare.jobs['plan']?.steps?.find((step) => step.id === 'revisions')?.run).toContain(
      '--arg case "$CAPTURE_CASE"',
    );
  });

  test('an absent or ambiguous title in either revision fails before any capture job can start', () => {
    expect(caseCheck?.needs).toBe('plan');
    expect(compare.jobs['capture']?.needs).toEqual(['plan', 'case']);
    const steps = caseCheck?.steps ?? [];
    // Every step is gated on a named case, and the job runs the checker from the dispatching revision.
    for (const step of steps) expect(step.if).toBe("${{ inputs.case != '' }}");
    expect(steps.map((step) => step.with?.['sparse-checkout'])).toContain(
      'applications/interborough/scripts/design-review-case-check.ts',
    );
    const check = steps.find((step) => step.run?.includes('design-review-case-check.ts'));
    expect(check?.run).toContain('git archive "$BASE_SHA" | tar -x -C "$base"');
    expect(check?.run).toContain('(cd "$base" && bun install --frozen-lockfile)');
    expect(check?.run).toContain('--base "$base/applications/interborough"');
    expect(check?.run).toContain('--head "$GITHUB_WORKSPACE/applications/interborough"');
    // The check lists the tests: it starts no fixture and no browser, and never calls the capture.
    expect(check?.run).not.toContain('design-review-capture');
    expect(JSON.stringify(caseCheck)).not.toContain('playwright:v');
  });

  test('a spec-wide comparison keeps working with no case', () => {
    expect(Object.keys(compare.jobs)).toEqual(['plan', 'case', 'capture', 'compare']);
    expect(compare.on['workflow_dispatch']?.inputs?.['case']).toMatchObject({ default: '' });
    expect(compare.jobs['plan']?.steps?.[0]?.run).toContain('case must be one line');
  });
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
  case: null as string | null,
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
    caseTitle?: string | null,
  ): Promise<void>;
};

test('the merge forwards only receipts from the shards with images', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'design-review-render-'));
  const out = join(workspace, 'design-review-merged');
  const receipt = {
    sha: scope.beforeSha,
    sourceMode: scope.sourceMode,
    chromiumRasterizationFlag: '--disable-gpu-rasterization',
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
    // A named case must be the one the merge was told to expect, and an unnamed run must have none.
    expect(
      await throwingRejectionOf(
        mergeSourceReceipts(workspace, receipt.sha, ['light'], receipt.data, 'one named test'),
      ),
    ).toThrow('Invalid archived render receipt from capture-light-2');
    await Bun.write(shardReceipt, JSON.stringify({ ...receipt, case: 'one named test' }));
    await mergeSourceReceipts(workspace, receipt.sha, ['light'], receipt.data, 'one named test');
    expect(await Bun.file(mergedReceipt).json()).toEqual([{ ...receipt, case: 'one named test' }]);
    expect(
      await throwingRejectionOf(
        mergeSourceReceipts(workspace, receipt.sha, ['light'], receipt.data),
      ),
    ).toThrow('Invalid archived render receipt from capture-light-2');
  } finally {
    await rm(workspace, { recursive: true, force: true });
  }
});

test.each([
  'identical',
  'named case',
  'wrong case',
  'strict difference',
  'interface change',
  'field mismatch',
  'bad receipt',
  'wrong scheme',
  'wrong data',
  'wrong rasterization flag',
  'missing arm',
  'missing manifest',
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
    case: scenario === 'named case' || scenario === 'wrong case' ? 'one named test' : null,
    changedInterfacePaths: interfaceChanged ? ['components/cinder/src/button.css'] : [],
  };
  try {
    for (const [directory, sha] of [
      [before, scope.beforeSha],
      [after, scope.afterSha],
    ] as const) {
      if (directory === after && scenario === 'missing arm') continue;
      const png = new PNG({ width: 1, height: 1 });
      png.data.fill(directory === after && pixelsChanged ? 255 : 0);
      await Bun.write(join(directory, viewport), PNG.sync.write(png));
      if (directory !== after || scenario !== 'missing manifest')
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
                  scheme:
                    directory === after && scenario === 'wrong scheme' ? 'dark' : scope.scheme,
                  data: directory === after && scenario === 'wrong data' ? 'stress' : scope.data,
                  ...(scenario === 'named case' || scenario === 'wrong case'
                    ? {
                        case:
                          directory === after && scenario === 'wrong case'
                            ? 'another test'
                            : 'one named test',
                      }
                    : {}),
                  chromiumRasterizationFlag:
                    directory === after && scenario === 'wrong rasterization flag'
                      ? undefined
                      : '--disable-gpu-rasterization',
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
    const rejections: Partial<Record<typeof scenario, string>> = {
      'bad receipt': 'capture receipt does not match sha',
      'wrong scheme': 'capture receipt does not match scheme',
      'wrong data': 'capture receipt does not match data',
      'wrong case': 'capture receipt does not match case',
      'wrong rasterization flag': 'capture receipt does not match chromiumRasterizationFlag',
      'missing arm': 'capture-source.json',
      'moved specification': 'capture receipt does not match specification',
      'missing scheme': 'did not record every planned scheme',
    };
    const rejection = rejections[scenario];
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
      expect(await comparison).toBe(
        scenario === 'identical' || scenario === 'named case' || interfaceChanged ? 0 : 1,
      );
    }

    if (rejection || scenario === 'field mismatch' || scenario === 'missing manifest') {
      expect(await report.exists()).toBe(false);
      expect(await review.exists()).toBe(false);
      if (scenario === 'field mismatch') {
        expect(diagnostics.join('')).toContain('After only: newField');
      }
      const failedScope = await Bun.file(join(out, 'scope.json')).json();
      expect(failedScope).toMatchObject(plannedScope);
      expect(failedScope).not.toHaveProperty('reportDigest');
    } else if (scenario === 'bad report') {
      expect(await review.exists()).toBe(false);
      expect(diagnostics.join('')).toContain('diff-report.json');
    } else {
      expect(await Bun.file(join(out, 'scope.json')).json()).toMatchObject({
        ...plannedScope,
        reportDigest: createHash('sha256')
          .update(await report.bytes())
          .digest('hex'),
        renders: {
          before: [
            {
              sha: scope.beforeSha,
              specification: scope.selectedSpecifications[0],
              chromiumRasterizationFlag: '--disable-gpu-rasterization',
            },
          ],
          after: [
            {
              sha: scope.afterSha,
              specification: scope.selectedSpecifications[0],
              chromiumRasterizationFlag: '--disable-gpu-rasterization',
            },
          ],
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
