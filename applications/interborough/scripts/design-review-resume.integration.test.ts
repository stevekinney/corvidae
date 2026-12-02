/**
 * COR-3015: a capture whose fixture host dies halfway stops, and a resumed one finishes it. The
 * host is a real process that is really killed; the capture, the reporter, the case accounting and
 * the merge are the real ones; only Playwright is stood in for, by a driver that runs each listed
 * case against the host and reports it as Playwright would.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { captureDesignReview, type CaptureEnvironment } from './design-review-capture.ts';
import DesignReviewCaseReporter from './design-review-case-reporter.ts';
import type { CaptureCases } from './design-review-cases.ts';
import { mergeShards } from './design-review-merge.ts';

const FILE = 'e2e/15-view-states.spec.ts';
const TITLES = ['agents ready', 'agents empty', 'agents failed', 'agents loading'];

interface Host {
  readonly port: number;
  stop(): Promise<void>;
}

/** A fixture host in a process of its own, on a port it chooses. */
async function startHost(): Promise<Host> {
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      "const server = Bun.serve({ port: 0, fetch: () => new Response('ready') }); console.log(server.port);",
    ],
    { stdin: 'ignore', stdout: 'pipe', stderr: 'inherit' },
  );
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

/** Stands in for Playwright: runs the selected cases against `host`, reporting each. */
function playwright(host: Host, ran: string[], stopHostBefore?: string): CaptureEnvironment {
  return {
    standardOutput: () => {},
    standardError: () => {},
    portIsFree: () => true,
    sourceRevision: () => ({ revision: 'a'.repeat(40), clean: true }),
    async run(command, variables) {
      const out = variables['INTERBOROUGH_DESIGN_REVIEW_CAPTURE']!;
      const scheme = variables['INTERBOROUGH_DESIGN_REVIEW_COLOR_SCHEME']!;
      const listAt = command.indexOf('--test-list');
      const listed =
        listAt === -1 ? undefined : (await readFile(command[listAt + 1]!, 'utf8')).split('\n');
      const titles = TITLES.filter(
        (title) => listed === undefined || listed.includes(`[chromium] › ${FILE} › ${title}`),
      );
      const reported = titles.map((title) => ({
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
      reporter.onBegin({ rootDir: '/tests' }, { allTests: () => reported });
      let failed = false;
      for (const entry of reported) {
        if (stopped) break;
        if (entry.title === stopHostBefore) await host.stop();
        ran.push(entry.title);
        try {
          const page = await fetch(`http://localhost:${host.port}/`);
          const slug = `${entry.title.replaceAll(' ', '-')}-${scheme}`;
          const viewport = `screens/${slug}.png`;
          await Bun.write(join(out, viewport), `${await page.text()} ${slug}`);
          const line = {
            source: '15-view-states.spec.ts',
            route: '/agents',
            state: entry.title,
            width: 1280,
            colorScheme: scheme,
            viewport,
          };
          const manifest = join(out, 'manifest.jsonl');
          const earlier = (await Bun.file(manifest).exists())
            ? await readFile(manifest, 'utf8')
            : '';
          await writeFile(manifest, `${earlier}${JSON.stringify(line)}\n`);
          const taken = join(out, 'case-captures.jsonl');
          const cases = (await Bun.file(taken).exists()) ? await readFile(taken, 'utf8') : '';
          await writeFile(
            taken,
            `${cases}${JSON.stringify({ case: `${FILE} › ${entry.title}`, scheme, viewport })}\n`,
          );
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

let root = '';
let first: Host;
let second: Host;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'design-review-resume-'));
});
afterAll(async () => {
  await first?.stop();
  await second?.stop();
  await rm(root, { recursive: true, force: true });
});

const arguments_ = (out: string, ...more: string[]) => [
  '--out',
  out,
  '--scheme',
  'light',
  '--specs',
  'states',
  ...more,
];

/** The merge a hosted run makes of one scheme's one shard. */
async function merge(attempt: string, name: string) {
  const shardsDirectory = join(root, `${name}-shards`);
  await cp(attempt, join(shardsDirectory, 'capture-light-1'), { recursive: true });
  return mergeShards({
    shardsDirectory,
    out: join(root, name),
    schemes: ['light'],
    shardCount: 1,
  });
}
const read = async <T>(path: string): Promise<T> => JSON.parse(await readFile(path, 'utf8')) as T;
const outcomes = (cases: CaptureCases, scheme: string) =>
  cases.schemes[scheme]?.map((record) => [record.titles[0], record.outcome]);

describe('an interrupted design capture resumes (COR-3015)', () => {
  test('stops at the lost host, then reuses what finished and runs only the rest', async () => {
    const attempt = join(root, 'attempt-1');
    first = await startHost();
    const ranFirst: string[] = [];
    expect(
      await captureDesignReview(arguments_(attempt), playwright(first, ranFirst, 'agents failed')),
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
      { scheme: 'light', kind: 'host', case: `${FILE} › agents failed` },
    ]);
    const receipt = await read(join(attempt, 'summary.json'));
    expect(receipt).toMatchObject({
      clean: false,
      infrastructure: { kind: 'host' },
      cases: { passed: 2, infrastructure: 1, unstarted: 1 },
    });
    // The merge still refuses the interrupted attempt as it is.
    expect((await merge(attempt, 'merged-interrupted')).clean).toBe(false);

    // A copy whose first frame was lost: that case is incomplete and runs again.
    const damaged = join(root, 'damaged');
    await cp(attempt, damaged, { recursive: true });
    await rm(join(damaged, 'screens/agents-ready-light.png'));

    second = await startHost();
    const ranSecond: string[] = [];
    const resumed = join(root, 'attempt-2');
    expect(
      await captureDesignReview(
        arguments_(resumed, '--resume', attempt),
        playwright(second, ranSecond),
      ),
    ).toBe(0);
    expect(ranSecond).toEqual(['agents failed', 'agents loading']);
    expect(await read(join(resumed, 'summary.json'))).toMatchObject({
      captures: 4,
      clean: true,
      resumedFrom: attempt,
      cases: { passed: 4, reused: 2, unstarted: 0 },
    });
    expect(await readFile(join(resumed, 'screens/agents-ready-light.png'), 'utf8')).toBe(
      await readFile(join(attempt, 'screens/agents-ready-light.png'), 'utf8'),
    );
    // The first attempt's receipt is as it was.
    expect(await read(join(attempt, 'summary.json'))).toEqual(receipt);
    expect(await merge(resumed, 'merged')).toMatchObject({
      captures: 4,
      clean: true,
      problems: [],
    });

    const ranDamaged: string[] = [];
    expect(
      await captureDesignReview(
        arguments_(join(root, 'attempt-3'), '--resume', damaged),
        playwright(second, ranDamaged),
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
        ...playwright(second, ran),
        sourceRevision: () => ({ revision, clean }),
      };
      expect(
        await captureDesignReview(arguments_(refused, '--resume', attempt, ...extra), environment),
      ).toBe(2);
      expect(ran).toEqual([]);
      expect(existsSync(refused)).toBe(false);
    }
    const manifest = await readFile(join(attempt, 'manifest.jsonl'), 'utf8');
    await writeFile(join(damaged, 'manifest.jsonl'), `${manifest}${manifest}`);
    expect(
      await captureDesignReview(arguments_(refused, '--resume', damaged), playwright(second, [])),
    ).toBe(2);
  });

  test('a host lost in the first scheme leaves the second unstarted by name, then runs it', async () => {
    const attempt = join(root, 'both-1');
    const host = await startHost();
    const ranFirst: string[] = [];
    const both = (out: string, ...more: string[]) => [
      '--out',
      out,
      '--scheme',
      'both',
      '--specs',
      'states',
      ...more,
    ];
    expect(
      await captureDesignReview(both(attempt), playwright(host, ranFirst, 'agents empty')),
    ).toBe(1);
    expect(ranFirst).toEqual(['agents ready', 'agents empty']);
    const interrupted = await read<CaptureCases>(join(attempt, 'cases.json'));
    expect(outcomes(interrupted, 'dark')).toEqual(TITLES.map((title) => [title, 'unstarted']));

    const ranSecond: string[] = [];
    expect(
      await captureDesignReview(
        both(join(root, 'both-2'), '--resume', attempt),
        playwright(second, ranSecond),
      ),
    ).toBe(0);
    expect(ranSecond).toEqual([...TITLES.slice(1), ...TITLES]);
  });
});
