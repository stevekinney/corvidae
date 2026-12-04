/**
 * COR-3015: a capture whose fixture host dies halfway stops, and a resumed one finishes it. The
 * host is a real process that is really killed; the capture, the reporter, the case accounting and
 * the merge are the real ones. Which cases a command selects is real Playwright's answer (`--list`
 * with the command's own selection, which starts no browser); only running them is stood in for, by
 * a driver that runs each selected case against the host and reports it as Playwright would.
 */
import { outcomeOf, rethrow, runWithHangGuard, spawnWithHangGuard } from '@lostgradient/testing';
import { expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { captureDesignReview, type CaptureEnvironment } from './design-review-capture.ts';
import DesignReviewCaseReporter from './design-review-case-reporter.ts';
import type { CaptureCases } from './design-review-cases.ts';
import { mergeShards } from './design-review-merge.ts';

const FILE = 'e2e/15-view-states.spec.ts';
const TITLES = ['agents ready', 'agents empty', 'agents failed', 'agents loading'];

/** A test's title, or a describe's title with the tests it holds. */
type Declared = string | readonly [describe: string, tests: readonly string[]];

/** A Playwright project in `root` holding one specification that declares `declared`, in order. */
async function writeProject(root: string, declared: readonly Declared[]): Promise<string> {
  const declare = (entry: Declared): string =>
    typeof entry === 'string'
      ? `test(${JSON.stringify(entry)}, () => {});`
      : `test.describe(${JSON.stringify(entry[0])}, () => { ${entry[1].map(declare).join(' ')} });`;
  const library = Bun.resolveSync('@playwright/test', import.meta.dir);
  const project = join(root, 'project');
  await Bun.write(
    join(project, 'tests', FILE),
    `import { test } from ${JSON.stringify(library)};\n${declared.map(declare).join('\n')}\n`,
  );
  await Bun.write(
    join(project, 'playwright.config.mjs'),
    "export default { testDir: './tests', projects: [{ name: 'chromium' }] };\n",
  );
  return project;
}

/** Two projects whose cases render the same joined title but have distinct Playwright ids. */
async function writeCollidingProject(root: string): Promise<string> {
  const library = Bun.resolveSync('@playwright/test', import.meta.dir);
  const project = join(root, 'colliding-project');
  for (const [directory, declaration] of [
    ['first', "test.describe('a', () => { test('b', () => {}); });"],
    ['second', "test('a › b', () => {});"],
  ] as const)
    await Bun.write(
      join(project, directory, 'tests', FILE),
      `import { test } from ${JSON.stringify(library)};\n${declaration}\n`,
    );
  await Bun.write(
    join(project, 'playwright.config.mjs'),
    "export default { projects: [{ name: 'first', testDir: './first/tests' }, { name: 'second', testDir: './second/tests' }] };\n",
  );
  return project;
}

/**
 * The identities of the cases real Playwright selects for `command`, journaled by the real case
 * reporter where the capture reads them.
 */
async function selectedByPlaywright(
  project: string,
  command: readonly string[],
  variables: Record<string, string>,
): Promise<Array<{ id: string; title: string }>> {
  const library = dirname(Bun.resolveSync('@playwright/test', import.meta.dir));
  const listing = await runWithHangGuard(
    [
      process.execPath,
      '--bun',
      join(library, 'cli.js'),
      'test',
      '--list',
      '--config',
      'playwright.config.mjs',
      `--reporter=${join(import.meta.dir, 'design-review-case-reporter.ts')}`,
      // What follows the gated suite's own arguments: the specifications and the selection.
      ...command.slice(command.indexOf('--playwright-child') + 1),
    ].filter((argument) => !argument.startsWith('--reporter=list')),
    { cwd: project, env: { ...process.env, ...variables } },
  );
  if (!listing.success) throw new Error(`playwright --list failed: ${listing.stderr.toString()}`);
  const journal = await readFile(
    join(
      variables['INTERBOROUGH_DESIGN_REVIEW_CAPTURE']!,
      `cases-${variables['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME']!}.jsonl`,
    ),
    'utf8',
  );
  const begin = JSON.parse(journal.split('\n')[0]!) as {
    cases: Array<{ id: string; title: string }>;
  };
  return begin.cases;
}

interface Host {
  readonly port: number;
  stop(): Promise<void>;
}

/** A fixture host in a process of its own, on a port it chooses. */
async function startHost(): Promise<Host> {
  const child = spawnWithHangGuard([
    'bun',
    '-e',
    "const server = Bun.serve({ port: 0, fetch: () => new Response('ready') }); console.log(server.port);",
  ]);
  const reader = child.stdout.getReader();
  let text = '';
  while (!text.includes('\n')) {
    const { done, value } = await reader.read();
    if (done) throw new Error('the fixture host exited before it listened');
    text += new TextDecoder().decode(value);
  }
  reader.releaseLock();
  return {
    port: Number(text.trim()),
    async stop() {
      child.kill('SIGKILL');
      await child.exited;
    },
  };
}

/** Stands in for a run: runs the cases `project` selects against `host`, reporting each. */
function playwright(
  project: string,
  host: Host,
  ran: string[],
  stopHostBefore?: string,
  stopHostAfter?: number,
): CaptureEnvironment {
  return {
    standardOutput: () => {},
    standardError: () => {},
    portIsFree: () => true,
    sourceRevision: () => ({ revision: 'a'.repeat(40), clean: true }),
    async run(command, variables) {
      const out = variables['INTERBOROUGH_DESIGN_REVIEW_CAPTURE']!;
      const scheme = variables['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME']!;
      const selected = await selectedByPlaywright(project, command, variables);
      const reported = selected.map(({ id, title }) => ({
        id,
        title,
        titlePath: () => ['', 'chromium', FILE, title],
        location: { file: join('/tests', FILE) },
      }));
      let stopped = false;
      const reporter = new DesignReviewCaseReporter(undefined, {
        journal: join(out, `cases-${scheme}.jsonl`),
        stop: () => {
          stopped = true;
        },
      });
      const append = async (name: string, line: unknown) => {
        const path = join(out, name);
        const earlier = (await Bun.file(path).exists()) ? await readFile(path, 'utf8') : '';
        await writeFile(path, `${earlier}${JSON.stringify(line)}\n`);
      };
      let failed = false;
      for (const [index, entry] of reported.entries()) {
        if (stopped) break;
        if (entry.title === stopHostBefore || index === stopHostAfter) await host.stop();
        ran.push(entry.title);
        try {
          const page = await fetch(`http://localhost:${host.port}/`);
          const slug = `${entry.id.replaceAll(/[^A-Za-z0-9]/gu, '-')}-${scheme}`;
          const viewport = `screens/${slug}.png`;
          await Bun.write(join(out, viewport), `${await page.text()} ${slug}`);
          await append('manifest.jsonl', {
            source: '15-view-states.spec.ts',
            route: '/agents',
            state: entry.title,
            width: 1280,
            colorScheme: scheme,
            viewport,
          });
          await append('case-captures.jsonl', {
            id: entry.id,
            scheme,
            viewport,
          });
          reporter.onTestEnd(entry, { status: 'passed' });
        } catch {
          failed = true;
          reporter.onTestEnd(entry, {
            status: 'failed',
            error: {
              message: `page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:${host.port}/`,
            },
          });
        }
        await reporter.onEnd();
      }
      return failed ? 1 : 0;
    },
  };
}

const read = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T;
const outcomes = (cases: CaptureCases, scheme: string) =>
  cases.schemes[scheme]?.map((record) => [record.title, record.outcome]);
const arguments_ = (scheme: string, out: string, ...more: string[]) => [
  '--out',
  out,
  '--scheme',
  scheme,
  '--specs',
  'states',
  ...more,
];

/** The merge a hosted run makes of one scheme's one shard. */
async function merge(root: string, attempt: string, name: string) {
  const shardsDirectory = join(root, `${name}-shards`);
  await cp(attempt, join(shardsDirectory, 'capture-light-1'), { recursive: true });
  return mergeShards({
    shardsDirectory,
    out: join(root, name),
    schemes: ['light'],
    shardCount: 1,
  });
}

/** Runs `scenario` with its own directory, and stops every host it started. */
async function withHosts(
  scenario: (root: string, start: () => Promise<Host>) => Promise<void>,
): Promise<void> {
  // Playwright names a test file by its path from the test directory, so no symlink stands between.
  const root = await realpath(await mkdtemp(join(tmpdir(), 'design-review-resume-')));
  const hosts: Host[] = [];
  try {
    await scenario(root, async () => {
      const host = await startHost();
      hosts.push(host);
      return host;
    });
  } finally {
    for (const host of hosts) await host.stop();
    await rm(root, { recursive: true, force: true });
  }
}

// The real hosts start at module scope, off Bun's per-test clock; each test rethrows its own.
const interruptedAndResumed = await outcomeOf(() =>
  withHosts(async (root, start) => {
    const light = (out: string, ...more: string[]) => arguments_('light', out, ...more);
    const attempt = join(root, 'attempt-1');
    const project = await writeProject(root, TITLES);
    const first = await start();
    const ranFirst: string[] = [];
    expect(
      await captureDesignReview(
        light(attempt),
        playwright(project, first, ranFirst, 'agents failed'),
      ),
    ).toBe(1);
    // The dead host stopped the shard: the fourth case never ran.
    expect(ranFirst).toEqual(['agents ready', 'agents empty', 'agents failed']);
    const interrupted = await read<CaptureCases>(join(attempt, 'cases.json'));
    expect(outcomes(interrupted, 'light')).toEqual([
      ['agents ready', 'passed'],
      ['agents empty', 'passed'],
      ['agents failed', 'infrastructure'],
      ['agents loading', 'unstarted'],
    ]);
    expect(interrupted.infrastructure).toMatchObject([
      { scheme: 'light', kind: 'host', title: 'agents failed' },
    ]);
    const receipt = await read(join(attempt, 'summary.json'));
    expect(receipt).toMatchObject({
      clean: false,
      infrastructure: { kind: 'host' },
      cases: { passed: 2, infrastructure: 1, unstarted: 1 },
    });
    // The merge still refuses the interrupted attempt as it is.
    expect(await merge(root, attempt, 'merged-interrupted')).toMatchObject({ clean: false });

    // A copy whose first frame was lost: that case is incomplete and runs again.
    const damaged = join(root, 'damaged');
    const readyFrame = interrupted.schemes['light']![0]!.artifacts[0]!.path;
    await cp(attempt, damaged, { recursive: true });
    await rm(join(damaged, readyFrame));

    const second = await start();
    const ranSecond: string[] = [];
    const resumed = join(root, 'attempt-2');
    expect(
      await captureDesignReview(
        light(resumed, '--resume', attempt),
        playwright(project, second, ranSecond),
      ),
    ).toBe(0);
    expect(ranSecond).toEqual(['agents failed', 'agents loading']);
    expect(await read(join(resumed, 'summary.json'))).toMatchObject({
      captures: 4,
      clean: true,
      resumedFrom: attempt,
      cases: { passed: 4, reused: 2, unstarted: 0 },
    });
    expect(await readFile(join(resumed, readyFrame), 'utf8')).toBe(
      await readFile(join(attempt, readyFrame), 'utf8'),
    );
    // The first attempt's receipt is as it was.
    expect(await read(join(attempt, 'summary.json'))).toEqual(receipt);
    expect(await merge(root, resumed, 'merged')).toMatchObject({
      captures: 4,
      clean: true,
      problems: [],
    });

    const ranDamaged: string[] = [];
    expect(
      await captureDesignReview(
        light(join(root, 'attempt-3'), '--resume', damaged),
        playwright(project, second, ranDamaged),
      ),
    ).toBe(0);
    expect(ranDamaged).toEqual(['agents ready', 'agents failed', 'agents loading']);

    // Evidence from another revision, a modified tree or another selection is never reused.
    const refused = join(root, 'refused');
    for (const [revision, clean, extra] of [
      ['b'.repeat(40), true, []],
      ['a'.repeat(40), false, []],
      ['a'.repeat(40), true, ['--grep', 'agents ready']],
    ] as const) {
      const ran: string[] = [];
      const environment = {
        ...playwright(project, second, ran),
        sourceRevision: () => ({ revision, clean }),
      };
      expect(
        await captureDesignReview(light(refused, '--resume', attempt, ...extra), environment),
      ).toBe(2);
      expect(ran).toEqual([]);
      expect(existsSync(refused)).toBe(false);
    }
    const manifest = await readFile(join(attempt, 'manifest.jsonl'), 'utf8');
    await writeFile(join(damaged, 'manifest.jsonl'), `${manifest}${manifest}`);
    expect(
      await captureDesignReview(
        light(refused, '--resume', damaged),
        playwright(project, second, []),
      ),
    ).toBe(2);
  }),
);

const secondSchemeUnstarted = await outcomeOf(() =>
  withHosts(async (root, start) => {
    const both = (out: string, ...more: string[]) => arguments_('both', out, ...more);
    const attempt = join(root, 'both-1');
    const project = await writeProject(root, TITLES);
    const ranFirst: string[] = [];
    expect(
      await captureDesignReview(
        both(attempt),
        playwright(project, await start(), ranFirst, 'agents empty'),
      ),
    ).toBe(1);
    expect(ranFirst).toEqual(['agents ready', 'agents empty']);
    const interrupted = await read<CaptureCases>(join(attempt, 'cases.json'));
    expect(outcomes(interrupted, 'dark')).toEqual(TITLES.map((title) => [title, 'unstarted']));

    const ranSecond: string[] = [];
    expect(
      await captureDesignReview(
        both(join(root, 'both-2'), '--resume', attempt),
        playwright(project, await start(), ranSecond),
      ),
    ).toBe(0);
    expect(ranSecond).toEqual([...TITLES.slice(1), ...TITLES]);
  }),
);

/** Titles a `--test-list` splits, trims, reads as more than one test, or cannot hold on a line. */
const LOST_ON = 'a run that does not exist is not found, with Runs › Not found for a breadcrumb';
const AWKWARD: readonly Declared[] = [
  ['group', ['member']],
  'agents ready',
  LOST_ON,
  // Also a describe's title: as a list line it takes `group › member` with it.
  'group',
  'a > b',
  '[chromium] # not a project or a comment',
  ' padded ',
  'two\nlines',
  ['Settings › Hooks', ['empty']],
];

const awkwardTitles = await outcomeOf(() =>
  withHosts(async (root, start) => {
    const light = (out: string, ...more: string[]) => arguments_('light', out, ...more);
    const attempt = join(root, 'awkward-1');
    const project = await writeProject(root, AWKWARD);
    const ranFirst: string[] = [];
    expect(
      await captureDesignReview(
        light(attempt),
        playwright(project, await start(), ranFirst, LOST_ON),
      ),
    ).toBe(1);
    expect(ranFirst).toEqual(['group › member', 'agents ready', LOST_ON]);

    const ranSecond: string[] = [];
    const resumed = join(root, 'awkward-2');
    expect(
      await captureDesignReview(
        light(resumed, '--resume', attempt),
        playwright(project, await start(), ranSecond),
      ),
    ).toBe(0);
    // Every outstanding case and no finished one.
    expect(ranSecond).toEqual([
      LOST_ON,
      'group',
      'a > b',
      '[chromium] # not a project or a comment',
      ' padded ',
      'two\nlines',
      'Settings › Hooks › empty',
    ]);
    expect(await read(join(resumed, 'summary.json'))).toMatchObject({
      captures: 9,
      clean: true,
      cases: { passed: 9, reused: 2, unstarted: 0 },
    });
  }),
);

const collidingTitles = await outcomeOf(() =>
  withHosts(async (root, start) => {
    const light = (out: string, ...more: string[]) => arguments_('light', out, ...more);
    const attempt = join(root, 'colliding-1');
    const project = await writeCollidingProject(root);
    const ranFirst: string[] = [];
    expect(
      await captureDesignReview(
        light(attempt),
        playwright(project, await start(), ranFirst, undefined, 1),
      ),
    ).toBe(1);
    const interrupted = await read<CaptureCases>(join(attempt, 'cases.json'));
    const [finished, interruptedCase] = interrupted.schemes['light']!;
    expect(finished?.title).toBe('a › b');
    expect(interruptedCase?.title).toBe('a › b');
    expect(finished?.id).not.toBe(interruptedCase?.id);
    expect(outcomes(interrupted, 'light')).toEqual([
      ['a › b', 'passed'],
      ['a › b', 'infrastructure'],
    ]);

    const resumed = join(root, 'colliding-2');
    const ranSecond: string[] = [];
    expect(
      await captureDesignReview(
        light(resumed, '--resume', attempt),
        playwright(project, await start(), ranSecond),
      ),
    ).toBe(0);
    expect(ranSecond).toEqual(['a › b']);
    expect(await read(join(resumed, 'outstanding-light.json'))).toEqual({
      status: 'failed',
      failedTests: [interruptedCase?.id],
    });
    expect(await read<CaptureCases>(join(resumed, 'cases.json'))).toMatchObject({
      schemes: {
        light: [
          { id: finished?.id, title: 'a › b', outcome: 'passed' },
          { id: interruptedCase?.id, title: 'a › b', outcome: 'passed' },
        ],
      },
    });

    for (const [name, corrupt] of [
      ['missing', (record: Record<string, unknown>) => delete record['id']],
      [
        'empty',
        (record: Record<string, unknown>) => {
          record['id'] = '';
        },
      ],
      [
        'duplicate',
        (record: Record<string, unknown>) => {
          record['id'] = finished?.id ?? '';
        },
      ],
    ] as const) {
      const malformed = join(root, `colliding-${name}`);
      await cp(attempt, malformed, { recursive: true });
      const previous = await read<{ schemes: Record<string, Array<Record<string, unknown>>> }>(
        join(malformed, 'cases.json'),
      );
      corrupt(previous.schemes['light']![1]!);
      await writeFile(join(malformed, 'cases.json'), JSON.stringify(previous));
      let launched = false;
      const environment = {
        ...playwright(project, await start(), []),
        async run() {
          launched = true;
          return 0;
        },
      } satisfies CaptureEnvironment;
      expect(
        await captureDesignReview(
          light(join(root, `${name}-out`), '--resume', malformed),
          environment,
        ),
      ).toBe(2);
      expect(launched).toBe(false);
    }
  }),
);

test('stops at the lost host, then reuses what finished and runs only the rest (COR-3015)', () => {
  rethrow(interruptedAndResumed);
});

test('a host lost in the first scheme leaves the second unstarted by name, then runs it', () => {
  rethrow(secondSchemeUnstarted);
});

test('resumes exactly the outstanding cases whatever their titles contain (COR-3015)', () => {
  rethrow(awkwardTitles);
});

test('uses ids when joined titles collide and refuses invalid resume ids before launch', () => {
  rethrow(collidingTitles);
});
