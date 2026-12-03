import { describe, expect, test } from 'bun:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import DesignReviewCaseReporter from './design-review-case-reporter.ts';
import { testList, type CaseRecord } from './design-review-cases.ts';

const reported = (title: string) => ({
  titlePath: () => ['', 'chromium', 'e2e/a.spec.ts', 'group', title],
  location: { file: '/tests/e2e/a.spec.ts' },
});

/** What one run journals for the failures given, with the host answering or not. */
async function journalOf(
  hostAnswers: boolean,
  drive: (reporter: DesignReviewCaseReporter) => void,
): Promise<{ lines: Record<string, unknown>[]; stops: number; probed: number[] }> {
  const directory = await mkdtemp(join(tmpdir(), 'design-review-journal-'));
  const journal = join(directory, 'cases-light.jsonl');
  const probed: number[] = [];
  let stops = 0;
  try {
    const reporter = new DesignReviewCaseReporter(undefined, {
      journal,
      accepts: async (port) => {
        probed.push(port);
        return hostAnswers;
      },
      stop: () => {
        stops += 1;
      },
    });
    drive(reporter);
    await reporter.onEnd();
    const text = await readFile(journal, 'utf8');
    return {
      lines: text
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line) as Record<string, unknown>),
      stops,
      probed,
    };
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const refused = 'page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:7401/agents\n  at …';
const fails = (message: string) => (reporter: DesignReviewCaseReporter) =>
  reporter.onTestEnd(reported('one'), { status: 'failed', error: { message } });

describe('the design capture case reporter (COR-3015)', () => {
  test('a refused connection to a host that is gone is infrastructure and stops the run', async () => {
    const { lines, stops, probed } = await journalOf(false, fails(refused));
    expect(probed).toEqual([7401]);
    expect(stops).toBe(1);
    expect(lines).toEqual([
      { event: 'end', case: 'e2e/a.spec.ts › group › one', outcome: 'infrastructure' },
      {
        event: 'infrastructure',
        kind: 'host',
        case: 'e2e/a.spec.ts › group › one',
        message: 'page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:7401/agents',
      },
    ]);
  });

  test.each([
    ['a refused connection while the host still answers', refused],
    ['an assertion', 'expect(locator).toBeVisible() failed'],
    ['a closed page, as a test timeout leaves', 'Target page, context or browser has been closed'],
  ])('%s stays a product failure and the run goes on', async (_name, message) => {
    const { lines, stops } = await journalOf(true, fails(message));
    expect(lines.map((line) => line['outcome'])).toEqual(['failed']);
    expect(stops).toBe(0);
  });

  test('an expected failure is the case passing', async () => {
    const { lines } = await journalOf(true, (reporter) =>
      reporter.onTestEnd(
        { ...reported('one'), expectedStatus: 'failed' },
        { status: 'failed', error: { message: 'expected' } },
      ),
    );
    expect(lines.map((line) => line['outcome'])).toEqual(['passed']);
  });

  // As Playwright 1.63 reports them: the cases a serial failure leaves behind are `skipped` with
  // `passed` expected; a declared or runtime `test.skip` expects `skipped`.
  test.each([
    ['passed', 'unstarted'],
    ['skipped', 'skipped'],
  ] as const)('a skipped case that expected %s is %s', async (expectedStatus, outcome) => {
    const { lines } = await journalOf(true, (reporter) =>
      reporter.onTestEnd({ ...reported('two'), expectedStatus }, { status: 'skipped' }),
    );
    expect(lines.map((line) => line['outcome'])).toEqual([outcome]);
  });

  test('a lost browser stops the run without asking the host', async () => {
    const { lines, stops, probed } = await journalOf(true, fails('browserType.launch: crashed'));
    expect(probed).toEqual([]);
    expect(stops).toBe(1);
    expect(lines[1]).toMatchObject({ event: 'infrastructure', kind: 'browser' });
  });

  // Playwright 1.63 begins with an empty list and only then reports the web server's failure.
  test('a web server that never started is recorded, and another error is not', async () => {
    const { lines, stops } = await journalOf(false, (reporter) => {
      reporter.onBegin({ rootDir: '/tests' }, { allTests: () => [] });
      reporter.onError({ message: 'SyntaxError: Unexpected token in e2e/a.spec.ts' });
      reporter.onError({ message: 'Error: Process from config.webServer was not able to start.' });
    });
    expect(stops).toBe(1);
    expect(lines).toMatchObject([
      { event: 'begin', cases: [] },
      { event: 'infrastructure', kind: 'startup' },
    ]);
  });

  test('the cases a run selected are journaled with the names a test list takes', async () => {
    const { lines } = await journalOf(true, (reporter) =>
      reporter.onBegin({ rootDir: '/tests' }, { allTests: () => [reported('375 > 320')] }),
    );
    const listed = (lines[0]?.['cases'] ?? []) as {
      case: string;
      file: string;
      titles: string[];
    }[];
    const [first] = listed;
    expect(first).toEqual({
      case: 'e2e/a.spec.ts › group › 375 > 320',
      file: 'e2e/a.spec.ts',
      titles: ['group', '375 > 320'],
    });
    const record = { ...first!, outcome: 'unstarted', screens: [], artifacts: [] } as CaseRecord;
    expect(testList([record])).toEqual({
      list: '[chromium] › e2e/a.spec.ts › group › 375 > 320\n',
    });
    expect(testList([{ ...record, titles: ['a › b'] }])).toEqual({ unlisted: record.case });
  });
});
