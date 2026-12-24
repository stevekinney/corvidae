import { describe, expect, test } from 'bun:test';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { playwrightBaseImage, readRepositoryPins, REPOSITORY_ROOT } from './renderer-pins.ts';

const workflow = readFileSync(
  resolve(REPOSITORY_ROOT, '.github/workflows/browser-suites.yml'),
  'utf8',
);
const targetedWorkflow = readFileSync(
  resolve(REPOSITORY_ROOT, '.github/workflows/targeted-checks.yml'),
  'utf8',
);

/** The text of one top-level job of the workflow, from its key to the next job's. */
function jobText(name: string, source = workflow): string {
  const start = source.indexOf(`\n  ${name}:\n`);
  expect(start).toBeGreaterThan(-1);
  const next = source.slice(start + 1).search(/\n {2}[a-z0-9_-]+:\n/u);
  return next === -1 ? source.slice(start) : source.slice(start, start + 1 + next);
}

// COR-2411: fixture screenshots need a consistent renderer, at the Playwright the lockfile resolves.
describe('the browser suites workflow', () => {
  test("runs the fixture suite in the baseline renderer's image", () => {
    const { playwrightVersion } = readRepositoryPins();
    expect(jobText('fixtures')).toContain(`image: ${playwrightBaseImage(playwrightVersion)}\n`);
  });

  // COR-2412: Interborough's layout checks measure text in the system font, which only the image
  // holds still; a bare runner's wider default sans cuts off text that fits elsewhere.
  test("runs Interborough's end-to-end suite in the same image", () => {
    const { playwrightVersion } = readRepositoryPins();
    expect(jobText('interborough')).toContain(`image: ${playwrightBaseImage(playwrightVersion)}\n`);
  });

  // COR-2983: Chromium and its system libraries come from the image, so no step of the root gate
  // waits on an Ubuntu mirror, and a failed fixture still reaches the bound evidence.
  test("runs Main's root browser fixtures in the same image, installing no OS package", () => {
    const { playwrightVersion } = readRepositoryPins();
    const image = playwrightBaseImage(playwrightVersion);
    const main = Bun.YAML.parse(
      readFileSync(resolve(REPOSITORY_ROOT, '.github/workflows/main.yml'), 'utf8'),
    ) as {
      jobs: Record<
        string,
        {
          if?: string;
          needs?: string[];
          container?: { image?: string };
          env?: Record<string, string>;
          steps?: { run?: string; uses?: string; with?: { name?: string; path?: string } }[];
        }
      >;
    };
    const running = Object.entries(main.jobs).filter(([, job]) =>
      job.steps?.some((step) => step.run?.includes('//#test:browser-fixtures')),
    );
    expect(running).toHaveLength(1);
    const [id, job] = running[0]!;
    expect(job.container?.image).toBe(image);
    expect(job.env?.['PLAYWRIGHT_BASE_IMAGE']).toBe(image);
    expect(job.steps?.map((step) => step.run ?? '').join('\n')).not.toMatch(
      /apt-get|playwright install/,
    );
    expect(job.if).toBe(main.jobs['root']?.if);
    for (const consumer of ['evidence', 'test-durations'])
      expect(main.jobs[consumer]?.needs).toContain(id);
    const report = job.steps?.find((step) => step.with?.name === `junit-${id}`)?.with?.path;
    expect(report).toContain('test-output/junit/*.xml');
    expect(report).toContain('testing/*/test-output/junit/*.xml');
    const turbo = JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, 'turbo.json'), 'utf8'));
    // A result recorded outside the image never replays inside it.
    expect(turbo.tasks['//#test:browser-fixtures'].env).toContain('PLAYWRIGHT_BASE_IMAGE');
  });

  test('verifies checkout identity from the container shell before launching Interborough browsers', () => {
    const capture = readFileSync(
      resolve(REPOSITORY_ROOT, '.github/workflows/design-review-capture.yml'),
      'utf8',
    )
      .split('\n  capture:\n')[1]
      ?.split('\n  merge:\n')[0];
    for (const [job, launch] of [
      [jobText('interborough'), 'bunx turbo run //#ci:browser-interborough'],
      [capture, 'bun scripts/design-review-capture.ts'],
      [jobText('interborough', targetedWorkflow), 'run-gated-browser-suite.ts'],
    ] as const) {
      expect(job).toBeDefined();
      const checkout = job?.indexOf('uses: actions/checkout@') ?? -1;
      const trust =
        job?.indexOf('git config --global --add safe.directory "$GITHUB_WORKSPACE"') ?? -1;
      const verify = job?.indexOf('git -C "$GITHUB_WORKSPACE" rev-parse --verify HEAD') ?? -1;
      expect(checkout).toBeGreaterThan(-1);
      expect(trust).toBeGreaterThan(checkout);
      expect(verify).toBeGreaterThan(trust);
      expect(job?.indexOf(launch)).toBeGreaterThan(verify);
    }
  });

  test('passes the PostgreSQL URL to the Interborough browser task through Turbo', () => {
    const configuration = JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, 'turbo.json'), 'utf8'));
    expect(configuration.tasks['//#ci:browser-interborough'].env).toContain(
      'WEFT_TEST_POSTGRES_URL',
    );
  });

  test('records the image that actually runs each browser replay', () => {
    const { playwrightVersion } = readRepositoryPins();
    for (const source of [workflow, targetedWorkflow]) {
      const images = [...source.matchAll(/^\s*CI_REPLAY_IMAGE: (.+)$/gm)].map((match) => match[1]);
      expect(images.length).toBeGreaterThan(0);
      expect(images.every((image) => image === playwrightBaseImage(playwrightVersion))).toBe(true);
    }
  });

  // COR-2461: the design-review capture runs where the end-to-end layout checks run, so its fonts match.
  test('runs the design-review capture in the same image, and uploads whatever it captured', () => {
    const { playwrightVersion } = readRepositoryPins();
    const capture = readFileSync(
      resolve(REPOSITORY_ROOT, '.github/workflows/design-review-capture.yml'),
      'utf8',
    );
    expect(capture).toContain(`image: ${playwrightBaseImage(playwrightVersion)}\n`);
    expect(capture).toMatch(/if: \$\{\{ always\(\) \}\}\n/u);
    expect(capture).not.toMatch(/run:[^\n]*\$\{\{ *inputs\./u);
  });

  test('does not set retired screenshot comparison modes in fixture jobs', () => {
    for (const job of ['fixtures', 'packages']) {
      expect(jobText(job)).toMatch(/CINDER_VISUAL_DIFF: capture\n/u);
    }
    expect(jobText('fixtures', targetedWorkflow)).not.toContain('CINDER_VISUAL_DIFF');
  });

  test('retains attached screenshot evidence from named Chromium specs after a pass', () => {
    const evidence = jobText('fixtures', targetedWorkflow)
      .split('    steps:')[1]
      ?.split('\n      - ')
      .find((step) => step.includes('name: playwright-fixture-evidence'));
    expect(evidence).toContain("if: ${{ !cancelled() && inputs.fixture_specs != '' }}");
    expect(evidence).toContain(
      'components/examples/browser/fixture-support/test-results/**/attachments/*.png',
    );
  });

  test.each([
    [
      'fixtures',
      '//#ci:browser-fixtures',
      '',
      'components/examples/browser/fixture-support/test-results',
    ],
    [
      'packages',
      '@lostgradient/terminal#test:browser',
      'components/terminal/',
      'browser/test-results',
    ],
  ])('retains the %s captures on success and on a cache hit', (job, taskId, prefix, results) => {
    const text = jobText(job);
    const capture = `${results}/fixture-screenshots`;
    const artifact = text
      .split('actions/upload-artifact@')
      .find((step) => step.includes(`${prefix}${capture}/**/*.png`));
    expect(text).toContain(`CINDER_VISUAL_CAPTURE_DIRECTORY: ${capture}\n`);
    expect(artifact).toContain('if: ${{ !cancelled() }}');
    expect(artifact).toContain(`${prefix}${capture}/**/*.png`);

    const configuration = JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, 'turbo.json'), 'utf8'));
    const task = configuration.tasks[taskId];
    expect(task.env).toContain('CINDER_VISUAL_CAPTURE_DIRECTORY');
    expect(task.outputs).toContain(job === 'fixtures' ? `${results}/**` : `${capture}/**`);
  });

  // COR-2080: the specs moved into the chat, editor and terminal packages run only through their
  // own `test:browser` tasks, so a workflow that stopped running `validate:batch` would drop them.
  test("runs the package browser suites in the baseline renderer's image", () => {
    const { playwrightVersion } = readRepositoryPins();
    const packages = jobText('packages');
    expect(packages).toContain(`image: ${playwrightBaseImage(playwrightVersion)}\n`);
  });

  test('runs each browser producer through credential isolation and hashes the wrapper', () => {
    const configuration = JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, 'turbo.json'), 'utf8'));
    const prohibited = [
      'TURBO_TOKEN',
      'TURBO_TEAM',
      'GITHUB_TOKEN',
      'GH_TOKEN',
      'CI_REPLAY_TOKEN',
      'ACTIONS_RUNTIME_TOKEN',
      'ACTIONS_ID_TOKEN_REQUEST_TOKEN',
    ];
    const names = [
      '//#ci:browser-fixtures',
      '@lostgradient/chat#test:browser',
      '@lostgradient/editor#test:browser',
      '@lostgradient/terminal#test:browser',
      '@lostgradient/credentials#test:browser',
    ];
    for (const name of names) {
      const task = configuration.tasks[name];
      expect(task.inputs).toContain('$TURBO_ROOT$/scripts/chef/ci-replay.ts');
      const declared = [
        ...(configuration.globalEnv ?? []),
        ...(configuration.globalPassThroughEnv ?? []),
        ...(task.env ?? []),
        ...(task.passThroughEnv ?? []),
      ];
      for (const key of prohibited) expect(declared).not.toContain(key);
      expect(declared.every((entry: string) => !entry.includes('*'))).toBe(true);
    }
    for (const job of ['fixtures', 'packages']) {
      expect(jobText(job)).toContain('CI_REPLAY_CREDENTIAL_BOUNDARY: producer-scrubbed\n');
      expect(jobText(job)).toContain('TURBO_ENV_MODE: strict\n');
      expect(jobText(job)).not.toContain("CI_REPLAY_NO_CREDENTIALS: 'true'\n");
    }
    for (const path of [
      'package.json',
      'components/chat/package.json',
      'components/editor/package.json',
      'components/terminal/package.json',
      'packages/credentials/package.json',
    ]) {
      const manifest = JSON.parse(readFileSync(resolve(REPOSITORY_ROOT, path), 'utf8'));
      const command =
        manifest.scripts[path === 'package.json' ? 'ci:browser-fixtures' : 'test:browser'];
      expect(command).toMatch(
        /scripts\/chef\/ci-replay\.ts isolated -- (?:env .+ )?bun --bun playwright test /u,
      );
    }
  });

  // Both suites gate (COR-2412). Job level only: a report upload step may fail without failing the job.
  test.each(['fixtures', 'packages', 'interborough'])('gates on the %s job', (job) => {
    expect(jobText(job)).not.toMatch(/\n {4}continue-on-error:/u);
  });

  // A shard count changed in one place but not the others runs some cases twice or never.
  test.each(['fixtures', 'interborough'])(
    'gives the %s job one shard count in its matrix, its name and PLAYWRIGHT_SHARD',
    (job) => {
      const text = jobText(job);
      const matrix = /\n {8}shard: \[([\d, ]+)\]\n/u.exec(text)?.[1];
      expect(matrix).toBeDefined();
      const shards = matrix!.split(',').map((value) => Number(value.trim()));
      expect(shards).toEqual(shards.map((_, index) => index + 1));
      expect(text).toContain(`PLAYWRIGHT_SHARD: \${{ matrix.shard }}/${String(shards.length)}\n`);
      expect(text).toMatch(
        new RegExp(
          `name: .*\\(\\$\\{\\{ matrix\\.shard \\}\\}/${String(shards.length)}\\)\\n`,
          'u',
        ),
      );
    },
  );
});

// COR-2966: `better-sqlite3` compiles with node-gyp when its prebuilt binary can't be fetched, and
// the Playwright image has no `make`, `g++` or `python3`, so a missed download failed `bun install`.
describe('Playwright native build prerequisites', () => {
  const workflowDirectory = resolve(REPOSITORY_ROOT, '.github/workflows');
  const jobs = readdirSync(workflowDirectory)
    .filter((file) => file.endsWith('.yml'))
    .flatMap((file) => {
      const source = readFileSync(resolve(workflowDirectory, file), 'utf8');
      const starts = [...source.matchAll(/\n {2}([a-z0-9_-]+):\n/gu)];
      return starts.map((match, index) => ({
        name: `${file}#${match[1]}`,
        text: source.slice(match.index, starts[index + 1]?.index ?? source.length),
      }));
    })
    .filter(({ text }) => text.includes('image: mcr.microsoft.com/playwright:'));

  // Discovery reads the workflow files, so an empty result would make the check below vacuous.
  test('finds the Playwright container jobs', () => {
    expect(jobs.length).toBeGreaterThan(0);
  });

  const dockerfile = readFileSync(
    resolve(REPOSITORY_ROOT, 'components/examples/browser/fixture-support/Dockerfile'),
    'utf8',
  );
  const containers = [
    ...jobs.map(({ name, text }) => [name, text, 'bun install'] as const),
    ['fixture renderer Dockerfile', dockerfile, 'ENTRYPOINT'] as const,
  ];
  test.each(containers)(
    'installs the native build tools before dependencies can be installed (%s)',
    (_name, text, boundary) => {
      const install = text.indexOf(boundary);
      expect(install).toBeGreaterThan(-1);
      // An install that runs no lifecycle script compiles nothing, so it needs no tools and no
      // apt mirror (COR-2983). Every `bun install` of the job has to be one.
      const installs = text.match(/bun install[^\n]*/gu) ?? [];
      if (installs.length > 0 && installs.every((line) => line.includes(' --ignore-scripts')))
        return;
      // Every package an `apt-get install` names before that point, however the steps split it.
      const installed = new Set(
        [
          ...text
            .slice(0, install)
            .replaceAll('\\\n', ' ')
            .matchAll(/apt-get install([^\n]*)/gu),
        ]
          .flatMap((match) => (match[1] ?? '').split(/\s+/u))
          .filter((word) => word !== '' && !word.startsWith('-')),
      );
      for (const tool of ['make', 'g++', 'python3']) expect(installed).toContain(tool);
    },
  );
});
