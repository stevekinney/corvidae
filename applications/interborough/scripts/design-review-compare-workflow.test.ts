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
import { mergeSourceReceipts } from './design-review-source-receipts.ts';

type Step = {
  id?: string;
  if?: string;
  uses?: string;
  with?: Record<string, unknown>;
  env?: Record<string, string>;
  run?: string;
};

type Job = {
  if?: string;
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
const reusable = './.github/workflows/design-review-capture.yml';
const comparison = compare.jobs['compare'];
const pairedCapture = capture.jobs['capture'];
const diff = comparison?.steps?.find((step) => step.id === 'diff');

describe('design review workflow contract', () => {
  test('uses read permissions and the existing action pins', () => {
    expect(compare.permissions).toEqual({ contents: 'read', actions: 'read' });
    expect(capture.permissions).toEqual({ contents: 'read' });
    for (const workflow of [capture, compare]) {
      const actions = stepsOf(workflow).flatMap((step) => (step.uses ? [step.uses] : []));
      expect(actions.length).toBeGreaterThan(0);
      for (const action of actions) expect(action).toMatch(/@[0-9a-f]{40}$/u);
    }
    expect(Object.values(compare.jobs).flatMap((job) => (job.uses ? [job.uses] : []))).toEqual([
      reusable,
    ]);
  });

  test('runs the comparison rules from the dispatching revision, not the candidate', async () => {
    const steps = comparison?.steps ?? [];
    const tooling = steps.find((step) => step.with?.['path'] === 'tooling');
    expect(tooling?.uses).toMatch(/^actions\/checkout@/u);
    expect(tooling?.with?.['ref']).toBeUndefined();
    const sparse = String(tooling?.with?.['sparse-checkout']).split('\n').filter(Boolean);
    expect(sparse).toContain('scripts/chef/design-capture-diff.ts');
    // Every module the script imports must come from the same revision.
    expect(sparse).toContain('scripts/chef/design-rows-resolved.ts');
    expect(sparse).toContain('applications/interborough/scripts/design-review-rows.ts');
    expect(sparse).toContain('applications/interborough/scripts/design-review-source-receipts.ts');
    const candidate = steps.find(
      (step) => step.uses?.startsWith('actions/checkout@') && step.with?.['ref'],
    );
    expect(steps.indexOf(tooling as Step)).toBeGreaterThan(steps.indexOf(candidate as Step));
    expect(diff?.run).toContain("'bun', 'tooling/scripts/chef/design-capture-diff.ts'");
    expect(diff?.run).not.toContain("'bun', 'scripts/chef/");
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

test('an archived capture finds the Cinder workspace in its own tree, never by a fixed directory', () => {
  // The directory differs across a rename, so no fixed name exists at both revisions.
  expect(captureCommand).not.toMatch(/components\/cinder/);
  expect(captureCommand).toContain("name === '@lostgradient/cinder'");
  expect(captureCommand).toContain('Expected exactly one @lostgradient/cinder workspace');
});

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
                args: [
                  ...launchOptions.args,
                  '--disable-gpu-rasterization',
                  '--disable-partial-raster',
                ],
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

  test('an absent or ambiguous title in either revision fails before any capture job can start', async () => {
    expect(caseCheck?.needs).toBe('plan');
    expect(compare.jobs['capture']?.needs).toEqual(['plan', 'case']);
    const steps = caseCheck?.steps ?? [];
    // Every step is gated on a named case, and the job runs the checker from the dispatching revision.
    for (const step of steps) expect(step.if).toBe("${{ inputs.case != '' }}");
    // The checker runs alone from a sparse checkout, so every local module it imports is in it.
    const checker = 'applications/interborough/scripts/design-review-case-check.ts';
    const sparse = steps
      .flatMap((step) => {
        const listed = step.with?.['sparse-checkout'];
        return typeof listed === 'string' ? listed.split('\n') : [];
      })
      .map((path) => path.trim());
    expect(sparse).toContain(checker);
    const source = await Bun.file(new URL(`../../../${checker}`, import.meta.url)).text();
    for (const [, specifier] of source.matchAll(/from '(\.\.?\/[^']+)'/g)) {
      expect(sparse).toContain(`applications/interborough/scripts/${specifier?.replace('./', '')}`);
    }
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

describe('a paired comparison merges and compares in one job (COR-3010)', () => {
  const runId = '42';
  const schemes = ['light', 'dark'];
  const substitute = (text: string, values: Record<string, string>) =>
    text.replaceAll(/\$\{\{ *([\w.]+) *\}\}/gu, (_match, name: string) => values[name] ?? name);
  const uploads = (job: Job | undefined) =>
    (job?.steps ?? []).filter((step) => step.uses?.startsWith('actions/upload-artifact@'));
  const downloads = (comparison?.steps ?? []).filter((step) =>
    step.uses?.startsWith('actions/download-artifact@'),
  );

  test('only the comparison follows the captures: the paired capture call merges nothing', () => {
    expect(capture.jobs['merge']?.if).toContain("inputs.base_ref == ''");
    expect(
      Object.entries(compare.jobs).filter(([, job]) => [job.needs].flat().includes('capture')),
    ).toEqual([['compare', comparison as Job]]);
  });

  test('it downloads exactly what both revisions upload for both schemes', () => {
    const uploaded = uploads(capture.jobs['capture'])
      .filter((step) => step.if?.includes("inputs.base_ref != ''"))
      .flatMap((step) =>
        schemes.map((scheme) =>
          substitute(String(step.with?.['name']), {
            'github.run_id': runId,
            'matrix.scheme': scheme,
            'inputs.artifact_suffix': '',
          }),
        ),
      );
    expect(uploaded).toHaveLength(4);
    const wanted = downloads.map((step) =>
      substitute(String(step.with?.['name']), { 'github.run_id': runId }),
    );
    expect(wanted.toSorted()).toEqual(uploaded.toSorted());
    // Each lands in its revision's directory, named so the merge reads its scheme and shard.
    for (const step of downloads) {
      const name = substitute(String(step.with?.['name']), { 'github.run_id': runId });
      const side = name.includes('-base-') ? 'base' : 'head';
      expect(substitute(String(step.with?.['path']), { 'github.run_id': runId })).toBe(
        `shards/${side}/${name}`,
      );
      // A dark or light only comparison never asks for the other scheme's artifact.
      expect(step.if).toContain(
        `inputs.scheme != '${name.includes('-light-') ? 'dark' : 'light'}'`,
      );
    }
  });

  test('it publishes both merged archives and the comparison under their existing names', () => {
    expect(
      uploads(comparison).map((step) =>
        substitute(String(step.with?.['name']), { 'github.run_id': runId }),
      ),
    ).toEqual([
      `design-review-capture-${runId}-base`,
      `design-review-capture-${runId}-head`,
      `design-review-compare-${runId}`,
    ]);
  });

  test('both revisions merge with their own SHA, and an incomplete capture is refused first', () => {
    const steps = comparison?.steps ?? [];
    for (const [id, revision] of [
      ['merge_base', 'base_sha'],
      ['merge_head', 'head_sha'],
    ] as const) {
      const merge = steps.find((step) => step.id === id);
      expect(merge?.env?.['CAPTURE_REF']).toBe(`\${{ needs.plan.outputs.${revision} }}`);
      expect(merge?.run).toContain('design-review-merge.ts');
      expect(merge?.run).toContain(
        'tooling/applications/interborough/scripts/design-review-source-receipts.ts',
      );
    }
    const refusal = steps.findIndex((step) =>
      step.if?.includes("needs.capture.result != 'success'"),
    );
    expect(steps[refusal]?.run).toContain('exit 1');
    expect(refusal).toBeGreaterThan(-1);
    expect(refusal).toBeLessThan(steps.indexOf(diff as Step));
    // The comparison keeps the default condition, so a failed merge or refusal stops it.
    expect(diff?.if).toBeUndefined();
  });

  test('a missing or foreign shard is refused before any comparison', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'design-review-pair-'));
    try {
      const shardsDirectory = join(workspace, 'shards');
      const shard = join(shardsDirectory, 'design-review-capture-42-base-light-1');
      const out = join(workspace, 'merged');
      await Bun.write(join(shard, 'summary.json'), JSON.stringify({ captures: 1, clean: true }));
      await Bun.write(
        join(shard, 'manifest.jsonl'),
        JSON.stringify({
          source: 'a.spec.ts',
          route: '/a',
          state: 'ready',
          width: 375,
          colorScheme: 'light',
          viewport: 'screens/a.png',
        }),
      );
      await Bun.write(join(shard, 'screens/a.png'), 'fixture');
      const merged = await mergeShards({
        shardsDirectory,
        out,
        schemes: ['light', 'dark'],
        shardCount: 1,
      });
      expect(merged.problems.join('\n')).toContain('dark shard 1 is missing');
      const receipts = { out, shardsDirectory, schemes: ['light'], data: 'showcase' };
      expect(
        await throwingRejectionOf(mergeSourceReceipts({ ...receipts, sha: 'a'.repeat(40) })),
      ).toThrow('unclean shard');
    } finally {
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

test('the merge forwards only receipts from the shards with images', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'design-review-render-'));
  const out = join(workspace, 'design-review-merged');
  const receipt = {
    sha: scope.beforeSha,
    sourceMode: scope.sourceMode,
    chromiumRasterizationFlag: '--disable-gpu-rasterization',
    chromiumPartialRasterizationFlag: '--disable-partial-raster',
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
    const merge = (caseTitle?: string) =>
      mergeSourceReceipts({
        out,
        shardsDirectory: join(workspace, 'shards'),
        sha: receipt.sha,
        schemes: ['light'],
        data: receipt.data,
        ...(caseTitle === undefined ? {} : { caseTitle }),
      });
    expect(await throwingRejectionOf(merge())).toThrow(
      'Missing archived render receipt from capture-light-2',
    );
    expect(await Bun.file(mergedReceipt).exists()).toBe(false);
    await Bun.write(shardReceipt, JSON.stringify(receipt));
    await merge();
    expect(await Bun.file(mergedReceipt).json()).toEqual([receipt]);
    // A named case must be the one the merge was told to expect, and an unnamed run must have none.
    expect(await throwingRejectionOf(merge('one named test'))).toThrow(
      'Invalid archived render receipt from capture-light-2',
    );
    await Bun.write(shardReceipt, JSON.stringify({ ...receipt, case: 'one named test' }));
    await merge('one named test');
    expect(await Bun.file(mergedReceipt).json()).toEqual([{ ...receipt, case: 'one named test' }]);
    expect(await throwingRejectionOf(merge())).toThrow(
      'Invalid archived render receipt from capture-light-2',
    );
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
  'partial rasterization left enabled',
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
                  chromiumPartialRasterizationFlag:
                    directory === after && scenario === 'partial rasterization left enabled'
                      ? undefined
                      : '--disable-partial-raster',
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
      'partial rasterization left enabled':
        'capture receipt does not match chromiumPartialRasterizationFlag',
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
              chromiumPartialRasterizationFlag: '--disable-partial-raster',
            },
          ],
          after: [
            {
              sha: scope.afterSha,
              specification: scope.selectedSpecifications[0],
              chromiumRasterizationFlag: '--disable-gpu-rasterization',
              chromiumPartialRasterizationFlag: '--disable-partial-raster',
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

describe('the comparison intent: a control and an expected fixture change (COR-2973)', () => {
  const home = 'screens/home.png';
  const summary = 'screens/summary.png';
  type Intent = 'identical' | 'expected-fixture-change';

  /** Capture both revisions of a fixture-only candidate and run the workflow's comparison step. */
  async function compareFixtureChange(options: {
    intent?: Intent | undefined;
    changed?: readonly string[];
    /** Screens only the candidate holds. */
    added?: readonly string[];
    resized?: boolean;
    sameRevision?: boolean;
    corruptReceipt?: boolean;
    /** The candidate also changed an interface path. */
    interfaceChanged?: boolean;
  }) {
    const root = await mkdtemp(join(tmpdir(), 'design-review-intent-'));
    const before = join(root, 'base');
    const after = join(root, 'head');
    const out = join(root, 'report');
    const afterSha = options.sameRevision ? scope.beforeSha : scope.afterSha;
    const plannedScope = {
      ...scope,
      afterSha,
      changedInterfacePaths: options.interfaceChanged
        ? ['applications/interborough/src/application/a.ts']
        : [],
      ...(options.intent === undefined ? {} : { comparisonIntent: options.intent }),
    };
    const diagnostics: string[] = [];
    try {
      for (const [directory, sha] of [
        [before, scope.beforeSha],
        [after, afterSha],
      ] as const) {
        const screens = [home, summary, ...(directory === after ? (options.added ?? []) : [])];
        for (const viewport of screens) {
          const side = directory === after;
          const size = side && options.resized && viewport === home ? 2 : 1;
          const png = new PNG({ width: size, height: size });
          png.data.fill(side && (options.changed ?? []).includes(viewport) ? 255 : 0);
          await Bun.write(join(directory, viewport), PNG.sync.write(png));
        }
        await Bun.write(
          join(directory, 'manifest.jsonl'),
          screens
            .map((viewport) =>
              JSON.stringify({
                viewport,
                width: 1,
                colorScheme: 'light',
                source: 'schedules-list.spec.ts',
              }),
            )
            .join('\n'),
        );
        await Bun.write(
          join(directory, 'capture-source.json'),
          JSON.stringify([
            {
              sha: directory === after && options.corruptReceipt ? scope.beforeSha : sha,
              sourceMode: scope.sourceMode,
              specification: scope.selectedSpecifications[0],
              scheme: scope.scheme,
              data: scope.data,
              chromiumRasterizationFlag: '--disable-gpu-rasterization',
              chromiumPartialRasterizationFlag: '--disable-partial-raster',
            },
          ]),
        );
      }
      let diffRuns = 0;
      const status = await diffAndCrop(
        async (args) => {
          if (args[0] !== 'crop') diffRuns += 1;
          return runDesignCaptureDiff(args, (message) => diagnostics.push(message));
        },
        plannedScope,
        String(options.interfaceChanged === true),
        before,
        after,
        out,
      ).catch((error: unknown) => (error instanceof Error ? error : new Error(String(error))));
      const read = async (name: string) => {
        const file = Bun.file(join(out, name));
        return (await file.exists()) ? await file.json() : undefined;
      };
      return {
        status,
        diffRuns,
        diagnostics: diagnostics.join(''),
        report: await read('diff-report.json'),
        review: await read('review-input.json'),
        recordedScope: await read('scope.json'),
        reportBytes: (await Bun.file(join(out, 'diff-report.json')).exists())
          ? await Bun.file(join(out, 'diff-report.json')).bytes()
          : undefined,
      };
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }

  test('a fixture-only candidate with a changed screen publishes it for independent review', async () => {
    const result = await compareFixtureChange({
      intent: 'expected-fixture-change',
      changed: [summary],
    });
    expect(result.status).toBe(0);
    expect(result.report).toMatchObject({
      beforeSha: scope.beforeSha,
      afterSha: scope.afterSha,
      comparisonIntent: 'expected-fixture-change',
      counts: { unchanged: 1, changed: 1, added: 0, removed: 0, resized: 0 },
    });
    // The review input carries the screens, the exact commits and the intent, and is not an auto pass.
    expect(result.review).toMatchObject({
      beforeSha: scope.beforeSha,
      afterSha: scope.afterSha,
      comparisonIntent: 'expected-fixture-change',
      autoPass: false,
      screens: [{ viewport: summary, status: 'changed' }],
    });
    // The scope keeps the intent and binds the verdicts to this exact report.
    expect(result.recordedScope).toMatchObject({
      beforeSha: scope.beforeSha,
      afterSha: scope.afterSha,
      comparisonIntent: 'expected-fixture-change',
      selectedSpecifications: scope.selectedSpecifications,
      reportDigest: createHash('sha256')
        .update(result.reportBytes ?? new Uint8Array())
        .digest('hex'),
    });
    expect(result.recordedScope).toHaveProperty('renders');
  });

  test('a declared change is enforced and recorded even when an interface path also changed', async () => {
    const shown = await compareFixtureChange({
      intent: 'expected-fixture-change',
      interfaceChanged: true,
      changed: [summary],
    });
    expect(shown.status).toBe(0);
    expect(shown.report).toMatchObject({ comparisonIntent: 'expected-fixture-change' });
    expect(shown.review).toMatchObject({ comparisonIntent: 'expected-fixture-change' });
    for (const rejected of [
      { changed: [] },
      { changed: [summary], added: ['screens/extra.png'] },
      { changed: [summary], resized: true },
    ]) {
      const result = await compareFixtureChange({
        intent: 'expected-fixture-change',
        interfaceChanged: true,
        ...rejected,
      });
      expect(result.status).toBe(1);
      expect(result.report).toMatchObject({ comparisonIntent: 'expected-fixture-change' });
    }
    // Without the declaration an interface change still only reviews.
    const review = await compareFixtureChange({ interfaceChanged: true, changed: [summary] });
    expect(review.status).toBe(0);
    expect(review.report).toMatchObject({ comparisonIntent: 'review' });
  });

  test('without the declaration the same candidate still fails strict equality', async () => {
    for (const intent of [undefined, 'identical' as const]) {
      const result = await compareFixtureChange({ intent, changed: [summary] });
      expect(result.status).toBe(1);
      expect(result.diagnostics).toContain('nondeterminism');
      expect(result.diagnostics).toContain(summary);
      expect(result.report).toMatchObject({ comparisonIntent: 'identical' });
      // The report and review input are still published for the failed control.
      expect(result.review).toBeDefined();
    }
  });

  test('a same-revision control fails on any pixel difference even when a change is declared', async () => {
    const result = await compareFixtureChange({
      intent: 'expected-fixture-change',
      changed: [summary],
      sameRevision: true,
    });
    expect(result.status).toBe(1);
    expect(result.diagnostics).toContain('nondeterminism');
    expect(result.report).toMatchObject({ comparisonIntent: 'identical' });
  });

  test('a declared change that is not shown, or that adds or resizes a screen, is not usable evidence', async () => {
    const unchanged = await compareFixtureChange({ intent: 'expected-fixture-change' });
    expect(unchanged.status).toBe(1);
    expect(unchanged.diagnostics).toContain('every screen is identical');
    const missing = await compareFixtureChange({
      intent: 'expected-fixture-change',
      changed: [summary],
      added: ['screens/extra.png'],
    });
    expect(missing.status).toBe(1);
    expect(missing.diagnostics).toContain('screens/extra.png (added)');
    const resized = await compareFixtureChange({
      intent: 'expected-fixture-change',
      changed: [summary],
      resized: true,
    });
    expect(resized.status).toBe(1);
    expect(resized.diagnostics).toContain('screens/home.png (resized)');
  });

  test('a failed capture receipt or an unknown intent stops before any pixel is compared', async () => {
    const corrupt = await compareFixtureChange({
      intent: 'expected-fixture-change',
      changed: [summary],
      corruptReceipt: true,
    });
    expect(String(corrupt.status)).toContain('capture receipt does not match sha');
    expect(corrupt.diffRuns).toBe(0);
    expect(corrupt.report).toBeUndefined();
    const unknown = await compareFixtureChange({
      intent: 'anything-goes' as Intent,
      changed: [summary],
    });
    expect(String(unknown.status)).toContain('Unknown comparison intent');
    expect(unknown.diffRuns).toBe(0);
  });

  test('the workflow declares the intent for dispatch and for callers, and Plan validates it', () => {
    for (const trigger of ['workflow_dispatch', 'workflow_call']) {
      expect(compare.on[trigger]?.inputs?.['intent']).toMatchObject({ default: 'identical' });
    }
    const planned = compare.jobs['plan']?.steps?.find((step) => step.run?.includes('INTENT'));
    expect(planned?.env).toMatchObject({ INTENT: '${{ inputs.intent }}' });
    expect(planned?.run).toContain('intent must be identical or expected-fixture-change');
    expect(planned?.run).toContain('showcase data only');
    const resolve = compare.jobs['plan']?.steps?.find((step) => step.id === 'revisions');
    expect(resolve?.run).toContain('--arg comparisonIntent "$INTENT"');
    expect(resolve?.run).toContain('needs a candidate that differs from its merge base');
  });

  test('the changed interface paths travel in a file, from the dispatching revision', () => {
    const resolve = compare.jobs['plan']?.steps?.find((step) => step.id === 'revisions');
    // A command-line argument overflows on a candidate that moves thousands of files (run 49195176143).
    expect(resolve?.run).not.toContain('--argjson changedInterfacePaths');
    expect(resolve?.run).toContain('--slurpfile changedInterfacePaths');
    expect(resolve?.run).toContain('bun tooling/scripts/chef/identical-moves-command.ts');
  });
});

test('a declared expectation is checked before any capture and covered after the merge (COR-2986)', () => {
  const script = 'design-review-source-receipts.ts';
  expect(Object.keys(capture.on['workflow_dispatch']?.inputs ?? {})).toContain('expectation');
  for (const [job, command] of [
    ['plan', 'check'],
    ['merge', 'cover'],
  ] as const) {
    const step = capture.jobs[job]?.steps?.find((candidate) =>
      candidate.run?.includes(`${script}" ${command}`),
    );
    expect(step?.env?.['CAPTURE_EXPECTATION']).toBe('${{ inputs.expectation }}');
    // The dispatching revision's rules judge it, never the candidate's.
    expect(step?.run).toContain('$GITHUB_WORKSPACE/tooling/');
  }
  const render = capture.jobs['capture']?.steps?.find((step) => step.env?.['ARCHIVED_SOURCE']);
  // A declared expectation always renders from an archive of the exact revision.
  expect(render?.env?.['ARCHIVED_SOURCE']).toContain("inputs.expectation != ''");
  expect(render?.env?.['CAPTURE_REF']).toContain('github.sha');
});
