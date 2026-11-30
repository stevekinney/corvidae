import { throwingRejectionOf } from '@lostgradient/testing/promise-outcome';
import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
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
const reusable = './.github/workflows/design-review-capture.yml';
const comparison = compare.jobs['compare'];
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
      expect(await comparison).toBe(scenario === 'identical' || interfaceChanged ? 0 : 1);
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
