import { describe, expect, test } from 'bun:test';
import {
  AGGREGATE_JOB,
  compare,
  failingSteps,
  failingTests,
  failureRecords,
  matchFlakeIssues,
  renderComparison,
  run,
  unparseableTestJobs,
  type RunFailures,
} from './ci-compare.ts';
import type { LinearClient } from './linear.ts';
import type { Runner } from './process-runner.ts';

const failures = (id: string, jobs: [string, string[]][], status = 'completed'): RunFailures => ({
  id,
  status,
  conclusion: jobs.length === 0 ? 'success' : 'failure',
  jobs: jobs.map(([name, tests]) => ({ name, tests })),
});

describe('failingTests', () => {
  test('reads each (fail) line under its job, once, without the duration', () => {
    const log = [
      'Tests (apps)\tUNKNOWN STEP\t2026-11-17T00:10:24Z ##[group]Run bun run test:self',
      'Tests (apps)\tRun bun test\t2026-11-17T00:10:25Z ##[group]src/schedule-detail.test.ts:',
      'Tests (apps)\tRun bun test\t2026-11-17T00:10:26Z (fail) ScheduleDetail > a current run [120111.22ms]',
      'Tests (apps)\tRun bun test\t2026-11-17T00:10:26Z (fail) ScheduleDetail > a current run [120111.22ms]',
      'Tests (apps)\tRun bun test\t2026-11-17T00:10:25Z (pass) storageGet > ok [0.62ms]',
      'Slow\tUNKNOWN STEP\t2026-11-16T22:59:13Z ##[group]Run bun run test:slow',
      'Slow\tUNKNOWN STEP\t2026-11-16T22:59:14Z ##[group]src/slow.test.ts:',
      'Slow\tUNKNOWN STEP\t2026-11-16T22:59:15Z (fail) two hosts > B completes [5521.48ms]',
    ].join('\n');
    expect(failingTests(log)).toEqual(
      new Map([
        ['Tests (apps)', ['src/schedule-detail.test.ts › ScheduleDetail > a current run']],
        ['Slow', ['src/slow.test.ts › two hosts > B completes']],
      ]),
    );
  });

  test('reads Playwright failure headings, not the progress lines', () => {
    const log = [
      'E2E (4/4)\tUNKNOWN STEP\t2026-11-17T00:03:02Z ##[group]Run bun --bun playwright test tests/e2e/settings.spec.ts',
      'E2E (4/4)\tUNKNOWN STEP\t2026-11-17T00:03:03Z [129/354] [chromium] › tests/e2e/settings.spec.ts:69:3 › draws a control',
      'E2E (4/4)\tUNKNOWN STEP\t2026-11-17T00:03:03Z   1) [chromium] › tests/e2e/settings.spec.ts:69:3 › draws a control ',
      'E2E (4/4)\tUNKNOWN STEP\t2026-11-17T00:03:03Z     Error: expect(locator).toBeVisible() failed',
    ].join('\n');
    expect(failingTests(log)).toEqual(
      new Map([['E2E (4/4)', ['tests/e2e/settings.spec.ts:69:3 › draws a control']]]),
    );
  });

  test('reads a Bun assertion without a fail summary by its owning file and expected assertion', () => {
    const log = [
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:34:00Z ##[group]Run bunx turbo run test --continue --filter=@lostgradient/example',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:34:01.1149205Z ##[group]src/lib/components/chat/chat.test.ts:',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:34:01.1163486Z error: expect(received).toContain(expected)',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:34:01.1162773Z ',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:34:01.1162993Z Expected to contain: "const shift = approvalArrivalShift(cardBox, viewportBox);"',
    ].join('\n');
    expect(failingTests(log)).toEqual(
      new Map([
        [
          'Affected fast-lane tests',
          [
            'src/lib/components/chat/chat.test.ts › expect(received).toContain(expected) › "const shift = approvalArrivalShift(cardBox, viewportBox);"',
          ],
        ],
      ]),
    );
  });

  test('does not classify an unqualified generic error in a file group as a known test', () => {
    const log = [
      'Tests (components)\tUNKNOWN STEP\t2026-11-17T19:21:39Z ##[group]Run bun run test:self',
      'Tests (components)\tRun bun test\t2026-11-17T19:21:40Z ##[group]src/lib/components/chat/chat.test.ts:',
      'Tests (components)\tRun bun test\t2026-11-17T19:21:40Z error: unexpected failure',
    ].join('\n');
    expect(failingTests(log)).toEqual(new Map());
    expect(unparseableTestJobs(log)).toEqual(new Set(['Tests (components)']));
  });

  test('does not turn a qualified failure unknown for Bun script-exit wrapper output', () => {
    const log = [
      'Tests\tUNKNOWN STEP\t2026-11-17T19:21:39Z ##[group]Run bun run test:slow',
      'Tests\tRun bun test\t2026-11-17T19:21:40Z ##[group]src/slow.test.ts:',
      'Tests\tRun bun test\t2026-11-17T19:21:41Z (fail) slow behavior > remains stable [1ms]',
      'Tests\tRun bun test\t2026-11-17T19:21:42Z error: script "test:slow" exited with code 1',
    ].join('\n');
    const identity = 'src/slow.test.ts › slow behavior > remains stable';
    expect(failingTests(log)).toEqual(new Map([['Tests', [identity]]]));
    expect(unparseableTestJobs(log)).toEqual(new Set());
    expect(
      compare(failures('candidate', [['Other topology', [identity]]]), [
        failures('main', [['Tests', [identity]]]),
      ]).hasNew,
    ).toBe(false);
  });

  describe('the derived aggregate job', () => {
    const known = 'src/a.test.ts › known failure';
    const main = [failures('main', [['Tests', [known]]])];

    test('is not new when the other failed jobs are all known', () => {
      const result = compare(
        failures('c', [
          ['Tests', [known]],
          [AGGREGATE_JOB, []],
        ]),
        main,
      );
      expect(result.hasNew).toBe(false);
      expect(renderComparison(result)).toContain(`known job ${AGGREGATE_JOB}`);
    });

    test('is new when it is the only failed job', () => {
      const result = compare(failures('c', [[AGGREGATE_JOB, []]]), main);
      expect(result.hasNew).toBe(true);
    });

    test('is new when another failed job is new', () => {
      const result = compare(
        failures('c', [
          ['Tests', ['src/a.test.ts › brand new']],
          [AGGREGATE_JOB, []],
        ]),
        main,
      );
      expect(result.jobs.find((job) => job.name === AGGREGATE_JOB)?.isNew).toBe(true);
      expect(result.hasNew).toBe(true);
    });
  });

  test('keeps a non-wrapper error after a qualified failure unknown', () => {
    const log = [
      'Tests\tUNKNOWN STEP\t2026-11-17T19:21:39Z ##[group]Run bun run test:slow',
      'Tests\tRun bun test\t2026-11-17T19:21:40Z ##[group]src/slow.test.ts:',
      'Tests\tRun bun test\t2026-11-17T19:21:41Z (fail) slow behavior > remains stable [1ms]',
      'Tests\tRun bun test\t2026-11-17T19:21:42Z error: database connection failed',
    ].join('\n');
    expect(unparseableTestJobs(log)).toEqual(new Set(['Tests']));
  });

  test.each(['toBe', 'toEqual', 'toThrow'])(
    'settles an expect(%s) assertion when its normal fail summary follows Expected substring',
    (matcher) => {
      const command = 'bun run test:self';
      const identity = `src/worktree.test.ts › lifecycle > ${matcher} remains known`;
      const log = [
        `Tests\tUNKNOWN STEP\t2026-11-17T22:09:50Z ##[group]Run ${command}`,
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z ##[group]src/worktree.test.ts:',
        `Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z error: expect(received).${matcher}(expected)`,
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z Expected substring: "processes are inside it: 10 bun"',
        `Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z (fail) lifecycle > ${matcher} remains known [1ms]`,
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z ##[error]Process completed with exit code 1.',
      ].join('\n');
      const records = failureRecords(log).get('Tests') ?? [];
      expect(records).toEqual([
        { kind: 'test', job: 'Tests', step: `${command}#1`, command, identity },
      ]);
      expect(
        compare(
          {
            id: 'candidate',
            status: 'completed',
            conclusion: 'failure',
            jobs: [{ name: 'Candidate', tests: [], failures: records }],
          },
          [
            {
              id: 'main',
              status: 'completed',
              conclusion: 'failure',
              jobs: [{ name: 'Main', tests: [], failures: records }],
            },
          ],
        ).hasNew,
      ).toBe(false);
    },
  );

  test('keeps assertion-only, generic-only, and residual generic errors unknown', () => {
    const command = 'bun run test:self';
    const base = [`Tests\tUNKNOWN STEP\t2026-11-17T22:09:50Z ##[group]Run ${command}`];
    const records = (lines: string[]) =>
      failureRecords([...base, ...lines].join('\n')).get('Tests') ?? [];
    for (const log of [
      [
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z ##[group]src/a.test.ts:',
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z error: expect(received).toThrow(expected)',
      ],
      [
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z ##[group]src/a.test.ts:',
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z error: module initialization failed',
      ],
      [
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z ##[group]src/a.test.ts:',
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z error: module initialization failed',
        'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z (fail) named failure [1ms]',
      ],
    ])
      expect(records(log)).toContainEqual({
        kind: 'unknown',
        job: 'Tests',
        step: `${command}#1`,
        command,
        diagnostic: 'unparseable test error',
      });
  });

  test('keeps a module-init error in file A unknown beside a known failure in file B', () => {
    const command = 'bun run test:self';
    const log = [
      `Tests\tUNKNOWN STEP\t2026-11-17T22:09:50Z ##[group]Run ${command}`,
      'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z ##[group]src/a.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z error: module initialization failed',
      'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z ##[group]src/b.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T22:09:51Z (fail) known failure [1ms]',
    ].join('\n');
    const records = failureRecords(log).get('Tests') ?? [];
    expect(records).toContainEqual({
      kind: 'unknown',
      job: 'Tests',
      step: `${command}#1`,
      command,
      diagnostic: 'unparseable test error',
    });
    expect(records).toContainEqual({
      kind: 'test',
      job: 'Tests',
      step: `${command}#1`,
      command,
      identity: 'src/b.test.ts › known failure',
    });
  });

  test('qualifies identical Bun tests by their Turbo workspace across changed job topology', () => {
    const log = [
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:21:18Z ##[group]Run bunx turbo run test --continue --filter=@lostgradient/example',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:21:19Z ##[group]@lostgradient/storage-lmdb:test',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:21:20Z ##[group]src/index.test.ts:',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:21:21Z (fail) package entry > exports the adapter [1ms]',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:21:22Z ##[group]@lostgradient/storage-postgres:test',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:21:23Z ##[group]src/index.test.ts:',
      'Affected fast-lane tests\tUNKNOWN STEP\t2026-11-17T18:21:24Z (fail) package entry > exports the adapter [1ms]',
    ].join('\n');
    expect(failingTests(log)).toEqual(
      new Map([
        [
          'Affected fast-lane tests',
          [
            '@lostgradient/storage-lmdb › src/index.test.ts › package entry > exports the adapter',
            '@lostgradient/storage-postgres › src/index.test.ts › package entry > exports the adapter',
          ],
        ],
      ]),
    );
  });

  test('retains each failed GitHub step independently from test evidence', () => {
    const log = [
      'Root checks\tUNKNOWN STEP\t2026-11-17T19:11:27Z ##[group]Run bun run lint:root',
      'Root checks\tUNKNOWN STEP\t2026-11-17T19:18:57Z error: script "audit" exited with code 1',
      'Root checks\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    expect(failingSteps(log)).toEqual(new Map([['Root checks', ['bun run lint:root']]]));
  });

  test('keeps every workflow test launcher without a qualified failed test unknown', () => {
    for (const command of [
      'bun test src/x.test.ts',
      'bun run test:self',
      'bun run test:browser-fixtures',
      'bun run test:slow --continue',
      'bunx turbo run test:slow --concurrency=1',
      'bun scripts/chef/ci-replay.ts run -- bash scripts/chef/targeted-unit.sh',
      'bun scripts/chef/ci-replay.ts run -- bunx turbo run //#ci:browser-fixtures',
      'bun scripts/chef/ci-replay.ts run -- bun scripts/affected-tests.ts run --isolated',
    ]) {
      const log = [
        `Tests\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run ${command}`,
        'Tests\tUNKNOWN STEP\t2026-11-17T19:18:58Z ##[error]Process completed with exit code 1.',
      ].join('\n');
      expect(failureRecords(log).get('Tests')).toEqual([
        { kind: 'unknown', job: 'Tests', step: `${command}#1`, command },
      ]);
    }
  });

  test('keeps an identityless failed launcher unknown when another launcher in its job named a test', () => {
    const known = 'src/known.test.ts › known failure > remains known';
    const log = [
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run bun run test:self',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:58Z ##[group]src/known.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:59Z (fail) known failure > remains known [1ms]',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:00Z ##[error]Process completed with exit code 1.',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:01Z ##[group]Run bun run test:browser-fixtures',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:02Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    const records = failureRecords(log).get('Tests') ?? [];
    expect(records).toContainEqual({
      kind: 'test',
      job: 'Tests',
      step: 'bun run test:self#1',
      command: 'bun run test:self',
      identity: known,
    });
    expect(records).toContainEqual({
      kind: 'unknown',
      job: 'Tests',
      step: 'bun run test:browser-fixtures#2',
      command: 'bun run test:browser-fixtures',
    });
    expect(
      compare(
        {
          id: 'candidate',
          status: 'completed',
          conclusion: 'failure',
          jobs: [{ name: 'Tests', tests: [], failures: records }],
        },
        [
          {
            id: 'main',
            status: 'completed',
            conclusion: 'failure',
            jobs: [{ name: 'Other', tests: [known] }],
          },
        ],
      ).hasNew,
    ).toBe(true);
  });

  test('does not merge repeated identical launcher commands across Run-step occurrences', () => {
    const command = 'bun run test:self';
    const log = [
      `Tests\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run ${command}`,
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:58Z ##[group]src/known.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:59Z (fail) known failure > remains known [1ms]',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:00Z ##[error]Process completed with exit code 1.',
      `Tests\tUNKNOWN STEP\t2026-11-17T19:19:01Z ##[group]Run ${command}`,
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:02Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    expect(failureRecords(log).get('Tests')).toContainEqual({
      kind: 'unknown',
      job: 'Tests',
      step: `${command}#2`,
      command,
    });
  });

  test('keeps an identityless test error unknown when the log has no Run-step boundary', () => {
    const log = [
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:58Z ##[group]src/unknown.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:59Z error: worker crashed',
    ].join('\n');
    expect(failureRecords(log).get('Tests')).toEqual([
      { kind: 'unknown', job: 'Tests', diagnostic: 'unparseable test error' },
    ]);
  });

  test.each([
    'bun --bun playwright test tests/e2e/x.spec.ts',
    'bun applications/interborough/scripts/run-gated-browser-suite.ts',
  ])('keeps a qualified Playwright failure known for %s', (command) => {
    const log = [
      `Browser\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run ${command}`,
      'Browser\tUNKNOWN STEP\t2026-11-17T19:18:58Z   1) [chromium] › tests/e2e/x.spec.ts:9:3 › keeps its identity',
      'Browser\tUNKNOWN STEP\t2026-11-17T19:18:59Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    expect(failureRecords(log).get('Browser')).toEqual([
      {
        kind: 'test',
        job: 'Browser',
        step: `${command}#1`,
        command,
        identity: 'tests/e2e/x.spec.ts:9:3 › keeps its identity',
      },
    ]);
  });

  test('keeps Playwright assertion details with their named failures', () => {
    const command = 'bunx turbo run //#ci:browser-interborough --log-order=stream';
    const title =
      'tests/e2e/run-page-states.spec.ts:311:5 › /workflows/:workflow/run — Run Again keeps Start run by the final field';
    const log = [
      `Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:01:17Z ##[group]Run ${command}`,
      `Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:03:28Z   1) [chromium] › ${title} › keeps Since help above a reachable Start run at 320 pixels `,
      'Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:03:28Z //:ci:browser-interborough: ',
      'Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Error: expect(locator).toBeVisible() failed',
      'Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:03:28Z //:ci:browser-interborough: ',
      "Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Locator: locator('[data-page=\"run-setup\"]').getByText('Only include changes merged after this date. Defaults to the last release.', { exact: true })",
      'Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Expected: visible',
      `Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:05:35Z   2) [chromium] › ${title} › keeps Since help above a reachable Start run at 375 pixels `,
      'Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:05:35Z //:ci:browser-interborough: ',
      'Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:05:35Z     Error: expect(locator).toBeVisible() failed',
      'Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:05:35Z //:ci:browser-interborough: ',
      "Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:05:35Z     Locator: locator('[data-page=\"run-setup\"]').getByText('Only include changes merged after this date. Defaults to the last release.', { exact: true })",
      'Browser suites / Interborough end-to-end (6/7)\tUNKNOWN STEP\t2026-11-30T15:05:35Z     Expected: visible',
    ].join('\n');
    const job = 'Browser suites / Interborough end-to-end (6/7)';
    expect(failingTests(log)).toEqual(
      new Map([
        [
          job,
          [
            `${title} › keeps Since help above a reachable Start run at 320 pixels`,
            `${title} › keeps Since help above a reachable Start run at 375 pixels`,
          ],
        ],
      ]),
    );
    expect(unparseableTestJobs(log)).toEqual(new Set());
  });

  test('keeps Playwright value assertion and missing element details with their named failures', () => {
    const job = 'Browser suites / Interborough end-to-end (8/10)';
    const prefix = `${job}\tUNKNOWN STEP\t2026-12-12T09:34:04Z //:ci:browser-interborough:`;
    const line = (text: string) => `${prefix}${text}`;
    const heading = (index: number, title: string) =>
      `${job}\tUNKNOWN STEP\t2026-12-12T09:34:04Z //:ci:browser-interborough:   ${index}) [chromium] › ${title}`;
    const log = [
      `${job}\tUNKNOWN STEP\t2026-12-12T09:29:00Z ##[group]Run bunx turbo run //#ci:browser-interborough --log-order=stream`,
      heading(1, 'tests/e2e/settings-general.spec.ts:177:3 › Settings › General › ready'),
      line(' '),
      line('     Error: expect(received).toBeGreaterThan(expected)'),
      line(' '),
      line('     Expected: > 215.59375'),
      line('     Received:   185.59375'),
      line(' '),
      line('       231 |     expect(revert?.y ?? 0).toBeGreaterThan(words.y)'),
      heading(2, 'tests/e2e/agents.spec.ts:40:3 › Agents › rows'),
      line(' '),
      line('     Error: expect(received).toEqual(expected) // deep equality'),
      line(' '),
      line('     Expected: []'),
      line('     Received: ["row"]'),
      heading(3, 'tests/e2e/list.spec.ts:44:3 › List › count'),
      line(' '),
      line('     Error: element(s) not found'),
      line(' '),
      line('     Call log:'),
      heading(4, 'tests/e2e/agents.spec.ts:90:3 › Agents › provider file'),
      line(' '),
      line('     Error: expect(locator).toContainText(expected) failed'),
      line(' '),
      line("     Locator: getByTestId('provider-configuration-file')"),
      line('     Expected substring: "/tmp/e2e/configuration.json"'),
      line('     Timeout: 120000ms'),
      line('     Error: element(s) not found'),
    ].join('\n');
    expect(failingTests(log)).toEqual(
      new Map([
        [
          job,
          [
            'tests/e2e/agents.spec.ts:40:3 › Agents › rows',
            'tests/e2e/agents.spec.ts:90:3 › Agents › provider file',
            'tests/e2e/list.spec.ts:44:3 › List › count',
            'tests/e2e/settings-general.spec.ts:177:3 › Settings › General › ready',
          ],
        ],
      ]),
    );
    expect(unparseableTestJobs(log)).toEqual(new Set());
    // The same detail with no named heading is still unknown evidence.
    const unnamed = log
      .split('\n')
      .filter((entry) => !entry.includes(') [chromium] ›'))
      .join('\n');
    expect(unparseableTestJobs(unnamed)).toEqual(new Set([job]));
  });

  test('keeps an unrelated Expected diagnostic unknown after a Playwright detail block', () => {
    const log = [
      'Browser\tUNKNOWN STEP\t2026-11-30T15:01:17Z ##[group]Run bun --bun playwright test tests/e2e/x.spec.ts',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z   1) [chromium] › tests/e2e/x.spec.ts:9:3 › keeps its identity',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Error: expect(locator).toBeVisible() failed',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Locator: locator(\'[data-page="x"]\')',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Expected: visible',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:29Z unrelated runner output',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:29Z     Expected: generic diagnostic',
    ].join('\n');
    expect(unparseableTestJobs(log)).toEqual(new Set(['Browser']));
  });

  test('keeps an Expected diagnostic unknown when it is separated from a Playwright locator', () => {
    const log = [
      'Browser\tUNKNOWN STEP\t2026-11-30T15:01:17Z ##[group]Run bun --bun playwright test tests/e2e/x.spec.ts',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z   1) [chromium] › tests/e2e/x.spec.ts:9:3 › keeps its identity',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Error: expect(locator).toBeVisible() failed',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Locator: locator(\'[data-page="x"]\')',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z //:ci:browser-interborough: ',
      'Browser\tUNKNOWN STEP\t2026-11-30T15:03:28Z     Expected: visible',
    ].join('\n');
    expect(unparseableTestJobs(log)).toEqual(new Set(['Browser']));
  });

  test('keeps a generic Expected detail unknown without a preceding Playwright failure', () => {
    const log = [
      'Browser\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run bun --bun playwright test tests/e2e/x.spec.ts',
      'Browser\tUNKNOWN STEP\t2026-11-17T19:18:59Z     Expected: visible',
    ].join('\n');
    expect(unparseableTestJobs(log)).toEqual(new Set(['Browser']));
  });

  test.each([
    'bun run test:self',
    'bun run test:browser-fixtures',
    'bunx turbo run test --continue --filter=@lostgradient/example',
    'bun run test:slow',
    'bunx turbo run test:slow --concurrency=1 --filter=@lostgradient/example',
  ])('keeps a matching qualified Bun failure known for %s', (command) => {
    const known = 'src/example.test.ts › remains known';
    const log = [
      `Tests\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run ${command}`,
      ...(command.includes('turbo')
        ? ['Tests\tUNKNOWN STEP\t2026-11-17T19:18:58Z ##[group]@lostgradient/example:test']
        : []),
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:59Z ##[group]src/example.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:00Z (fail) remains known [1ms]',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:01Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    const records = failureRecords(log).get('Tests') ?? [];
    expect(records).toContainEqual({
      kind: 'test',
      job: 'Tests',
      step: `${command}#1`,
      command,
      identity: command.includes('turbo') ? `@lostgradient/example › ${known}` : known,
    });
    expect(
      compare(
        {
          id: 'candidate',
          status: 'completed',
          conclusion: 'failure',
          jobs: [{ name: 'Tests', tests: [], failures: records }],
        },
        [
          {
            id: 'main',
            status: 'completed',
            conclusion: 'failure',
            jobs: [{ name: 'Main', tests: [], failures: records }],
          },
        ],
      ).hasNew,
    ).toBe(false);
  });

  test('does not let a Turbo task heading or file context qualify a later failed producer', () => {
    const command = 'bunx turbo run test --continue --filter=@lostgradient/example';
    const known = '@lostgradient/workspace-a › src/example.test.ts › remains known';
    const positiveLog = [
      `Tests\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run ${command}`,
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:58Z ##[group]@lostgradient/workspace-a:test',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:59Z ##[group]src/example.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:00Z (fail) remains known [1ms]',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:01Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    const negativeLog = [
      `Tests\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run ${command}`,
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:58Z ##[group]@lostgradient/workspace-a:test',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:59Z ##[group]src/example.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:00Z (fail) remains known [1ms]',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:01Z ##[group]@lostgradient/workspace-b:test',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:02Z ##[group]src/other.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:03Z error: workspace-b failed-producer marker',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:04Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    const positive = failureRecords(positiveLog).get('Tests') ?? [];
    const negative = failureRecords(negativeLog).get('Tests') ?? [];
    expect(positive).toEqual([
      { kind: 'test', job: 'Tests', step: `${command}#1`, command, identity: known },
    ]);
    expect(negative).toContainEqual({
      kind: 'unknown',
      job: 'Tests',
      step: `${command}#1`,
      command,
      diagnostic: 'unparseable test error',
    });
    expect(
      compare(
        {
          id: 'candidate',
          status: 'completed',
          conclusion: 'failure',
          jobs: [{ name: 'Tests', tests: [], failures: negative }],
        },
        [
          {
            id: 'main',
            status: 'completed',
            conclusion: 'failure',
            jobs: [{ name: 'Main', tests: [], failures: positive }],
          },
        ],
      ).hasNew,
    ).toBe(true);
  });

  test('does not carry file or pending assertion context into a later Run occurrence', () => {
    const first = 'bun run test:self';
    const second = 'bun run test:browser-fixtures';
    const log = [
      `Tests\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run ${first}`,
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:58Z ##[group]src/first.test.ts:',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:18:59Z error: expect(received).toContain(expected)',
      `Tests\tUNKNOWN STEP\t2026-11-17T19:19:00Z ##[group]Run ${second}`,
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:01Z Expected to contain: "stale assertion"',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:02Z (fail) stale file must not qualify [1ms]',
      'Tests\tUNKNOWN STEP\t2026-11-17T19:19:03Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    const records = failureRecords(log).get('Tests') ?? [];
    expect(records).not.toContainEqual(
      expect.objectContaining({
        kind: 'test',
        identity: 'src/first.test.ts › stale file must not qualify',
      }),
    );
    expect(records).toContainEqual({
      kind: 'unknown',
      job: 'Tests',
      step: `${second}#2`,
      command: second,
    });
  });
});

describe('compare', () => {
  const main = [
    failures('10', [['E2E (2/4)', ['chat layout']]]),
    failures('11', [['Test durations', []]]),
  ];

  test('a job and its tests that failed on main are known; the verdict passes', () => {
    const result = compare(
      failures('1', [
        ['E2E (2/4)', ['chat layout']],
        ['Test durations', []],
      ]),
      main,
    );
    expect(result.hasNew).toBe(false);
    expect(result.jobs.map((job) => job.seenIn)).toEqual([['10'], ['11']]);
  });

  test('a test job whose log names no failing test is unknown, never known by its name', () => {
    const result = compare(failures('1', [['E2E (2/4)', []]]), main);
    expect(result.jobs[0]?.unknown).toBe(true);
    expect(result.hasNew).toBe(true);
    expect(renderComparison(result)).toContain('UNKNOWN job E2E (2/4)');
  });

  test('a non-test job is judged by its name', () => {
    expect(compare(failures('1', [['Test durations', []]]), main).hasNew).toBe(false);
    expect(
      compare(failures('1', [['Workspace lint and type-check', []]]), [
        failures('12', [['Workspace lint and type-check', []]]),
      ]).hasNew,
    ).toBe(false);
  });

  test('a job main never failed is new', () => {
    const result = compare(failures('1', [['Tests (apps)', ['ScheduleDetail']]]), main);
    expect(result.hasNew).toBe(true);
    expect(renderComparison(result)).toContain('NEW job Tests (apps)');
  });

  test('a new test inside a job that also fails on main is new', () => {
    const result = compare(failures('1', [['E2E (2/4)', ['chat layout', 'composer']]]), main);
    expect(result.hasNew).toBe(true);
    expect(result.jobs[0]?.tests.map((t) => t.seenIn.length)).toEqual([1, 0]);
  });

  test('a new non-test step beside a known test remains new', () => {
    const result = compare(
      {
        id: '1',
        status: 'completed',
        conclusion: 'failure',
        jobs: [
          {
            name: 'Unit',
            tests: ['known'],
            steps: ['lint'],
            failures: [
              { kind: 'test', job: 'Unit', identity: 'known' },
              { kind: 'step', job: 'Unit', command: 'lint', diagnostic: 'new diagnostic' },
            ],
          },
        ],
      },
      [
        {
          id: '2',
          status: 'completed',
          conclusion: 'failure',
          jobs: [{ name: 'Unit', tests: ['known'], steps: [] }],
        },
      ],
    );
    expect(result.hasNew).toBe(true);
    expect(result.jobs[0]?.steps[0]?.seenIn).toEqual([]);
  });

  test('a known failed step beside a new test remains new', () => {
    const result = compare(
      {
        id: '1',
        status: 'completed',
        conclusion: 'failure',
        jobs: [
          {
            name: 'Unit',
            tests: ['new'],
            steps: ['lint'],
            failures: [
              { kind: 'test', job: 'Unit', identity: 'new' },
              { kind: 'step', job: 'Unit', command: 'lint', diagnostic: 'audit failed' },
            ],
          },
        ],
      },
      [
        {
          id: '2',
          status: 'completed',
          conclusion: 'failure',
          jobs: [
            {
              name: 'Unit',
              tests: ['known'],
              steps: ['lint'],
              failures: [
                { kind: 'test', job: 'Unit', identity: 'known' },
                { kind: 'step', job: 'Unit', command: 'lint', diagnostic: 'audit failed' },
              ],
            },
          ],
        },
      ],
    );
    expect(result.hasNew).toBe(true);
    expect(result.jobs[0]?.steps[0]?.seenIn).toEqual(['2']);
  });

  test('an unparseable test error remains new beside an otherwise known step', () => {
    const result = compare(
      {
        id: '1',
        status: 'completed',
        conclusion: 'failure',
        jobs: [{ name: 'Unit', tests: [], steps: ['lint'], unknown: true }],
      },
      [failures('2', [['Unit', []]])],
    );
    expect(result.hasNew).toBe(true);
    expect(result.jobs[0]?.unknown).toBe(true);
  });

  test('a same non-test command with a different or absent diagnostic remains new', () => {
    const comparison = (diagnostic: string | undefined) =>
      compare(
        {
          id: '1',
          status: 'completed',
          conclusion: 'failure',
          jobs: [
            {
              name: 'Root',
              tests: [],
              failures: [{ kind: 'step', job: 'Root', command: 'bun run lint:root', diagnostic }],
            },
          ],
        },
        [
          {
            id: '2',
            status: 'completed',
            conclusion: 'failure',
            jobs: [
              {
                name: 'Root',
                tests: [],
                failures: [
                  {
                    kind: 'step',
                    job: 'Root',
                    command: 'bun run lint:root',
                    diagnostic: 'error: script "audit" exited with code 1',
                  },
                ],
              },
            ],
          },
        ],
      );
    expect(comparison('error: script "lint:root" exited with code 1').hasNew).toBe(true);
    expect(comparison(undefined).hasNew).toBe(true);
  });

  test('a non-test command with only Bun script-exit wrapper evidence stays unknown', () => {
    const log = [
      'Root\tUNKNOWN STEP\t2026-11-17T19:18:57Z ##[group]Run bun run lint:root',
      'Root\tUNKNOWN STEP\t2026-11-17T19:18:58Z error: script "lint:root" exited with code 1',
      'Root\tUNKNOWN STEP\t2026-11-17T19:18:59Z ##[error]Process completed with exit code 1.',
    ].join('\n');
    expect(failureRecords(log).get('Root')).toEqual([
      { kind: 'unknown', job: 'Root', command: 'bun run lint:root' },
    ]);
  });

  test('a file-qualified test seen under a different control topology is known', () => {
    const result = compare(failures('1', [['E2E (4/4)', ['src/chat.test.ts › chat layout']]]), [
      failures('10', [['E2E (2/4)', ['src/chat.test.ts › chat layout']]]),
      ...main,
      failures('13', [['E2E (4/4)', ['other']]]),
    ]);
    expect(result.jobs[0]?.tests[0]?.seenIn).toEqual(['10']);
    expect(result.jobs[0]?.seenIn).toEqual(['10']);
    expect(result.hasNew).toBe(false);
  });

  test('a Playwright location identity seen under a different control topology is known', () => {
    const identity = 'tests/e2e/settings.spec.ts:69:3 › draws a control';
    const result = compare(failures('1', [['Browser shard (4/4)', [identity]]]), [
      failures('10', [['Browser shard (2/4)', [identity]]]),
    ]);
    expect(result.jobs[0]?.tests[0]?.seenIn).toEqual(['10']);
    expect(result.hasNew).toBe(false);
  });

  test('a same-title test from a different Turbo workspace remains new', () => {
    const result = compare(
      failures('1', [
        ['Tests (new)', ['@lostgradient/storage-lmdb › src/index.test.ts › package entry']],
      ]),
      [
        failures('2', [
          ['Tests (main)', ['@lostgradient/storage-postgres › src/index.test.ts › package entry']],
        ]),
      ],
    );
    expect(result.hasNew).toBe(true);
  });

  test('a same workspace, file and title remains known when its display job changes', () => {
    const identity = '@lostgradient/storage-lmdb › src/index.test.ts › package entry';
    const result = compare(failures('1', [['Affected fast-lane tests', [identity]]]), [
      failures('2', [['Tests (components)', [identity]]]),
    ]);
    expect(result.hasNew).toBe(false);
    expect(result.jobs[0]?.tests[0]?.seenIn).toEqual(['2']);
  });

  test('a bare title under a different job remains new', () => {
    expect(compare(failures('1', [['E2E (4/4)', ['chat layout']]]), main).hasNew).toBe(true);
  });

  test('a run that failed or was cancelled with no failed job never passes', () => {
    for (const conclusion of ['startup_failure', 'cancelled']) {
      const result = compare({ id: '1', status: 'completed', conclusion, jobs: [] }, main);
      expect(result.hasNew).toBe(true);
      expect(renderComparison(result)).toContain('NO EVIDENCE');
    }
    expect(compare(failures('1', []), main).hasNew).toBe(false);
  });

  test('a run that has not finished never passes', () => {
    const result = compare(failures('1', [], 'in_progress'), main);
    expect(result.hasNew).toBe(true);
    expect(renderComparison(result)).toContain('NOT COMPLETE');
  });

  test('names a matching COR flake and reports its recurrence after a completed repair', async () => {
    const client: LinearClient = {
      async request(document) {
        if (document.includes('FlakeIssues'))
          return {
            issues: {
              nodes: [
                {
                  identifier: 'COR-2504',
                  description:
                    'The slow test "two hosts > B completes" failed again. COR-1906 made it deterministic before.',
                  state: { name: 'In Progress', type: 'started' },
                },
                {
                  identifier: 'COR-irrelevant',
                  description:
                    'A matching title is not enough without this test in the description.',
                  state: { name: 'Done', type: 'completed' },
                },
              ],
            },
          } as never;
        if (document.includes('FlakeFix'))
          return {
            issue: { identifier: 'COR-1906', state: { name: 'Done', type: 'completed' } },
          } as never;
        throw new Error(`unexpected request ${document}`);
      },
    };
    const result = await matchFlakeIssues(
      compare(failures('1', [['Slow', ['src/host.test.ts › two hosts > B completes']]]), main),
      client,
    );
    expect(result.jobs[0]?.tests[0]?.flakes).toEqual([
      { identifier: 'COR-2504', recursAfter: 'COR-1906' },
    ]);
    expect(renderComparison(result)).toContain('COR-2504 recurs after COR-1906 Done');
  });

  test("keeps CI's new-failure verdict when flake lookup is unavailable", async () => {
    const result = await matchFlakeIssues(
      compare(failures('1', [['Unit', ['src/x.test.ts › a failure']]]), main),
      { request: async () => Promise.reject(new Error('Linear offline')) },
    );
    expect(result.hasNew).toBe(true);
    expect(renderComparison(result)).toContain('FLAKE LOOKUP UNAVAILABLE: Linear offline');
  });
});

describe('run', () => {
  test('reads the run and main runs through gh and exits 1 on a new failure', () => {
    const calls: string[][] = [];
    const runner: Runner = (command) => {
      calls.push(command);
      const joined = command.join(' ');
      if (joined.includes('run list'))
        return {
          code: 0,
          stderr: '',
          stdout: JSON.stringify([
            { databaseId: 5, conclusion: 'cancelled' },
            { databaseId: 7, conclusion: 'failure' },
          ]),
        };
      if (joined.includes('--log-failed'))
        return {
          code: 0,
          stderr: '',
          stdout: joined.includes(' 1 ')
            ? 'Unit\tstep\tt ##[group]Run bun run test:self\nUnit\tstep\tt ##[group]src/x.test.ts:\nUnit\tstep\tt (fail) brand new [1ms]'
            : '',
        };
      const id = command[3];
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          status: 'completed',
          conclusion: 'failure',
          jobs: [{ name: id === '1' ? 'Unit' : 'Durations', conclusion: 'failure' }],
        }),
      };
    };
    const result = run(['1', '--main-runs', '3'], runner);
    expect(result.code).toBe(1);
    expect(result.output).toContain('NEW test src/x.test.ts › brand new');
    expect(result.output).toContain('compared with 1 main run(s)');
    expect(calls.some((c) => c.includes('5'))).toBe(false);
    // Most completed main runs are replaced ones, so the listing reads well past the count.
    const list = calls.find((c) => c.includes('list')) ?? [];
    expect(list[list.indexOf('--limit') + 1]).toBe('100');
  });

  test('a run still in progress is judged not complete without asking for its failed logs', () => {
    const runner: Runner = (command) => {
      const joined = command.join(' ');
      if (joined.includes('--log-failed'))
        return { code: 1, stderr: 'run 1 is still in progress', stdout: '' };
      if (joined.includes('run list')) return { code: 0, stderr: '', stdout: '[]' };
      return {
        code: 0,
        stderr: '',
        stdout: JSON.stringify({
          status: 'in_progress',
          conclusion: '',
          jobs: [{ name: 'Chromium fixtures (1/4)', conclusion: 'failure' }],
        }),
      };
    };
    const result = run(['1'], runner);
    expect(result.code).toBe(1);
    expect(result.output).toContain('NOT COMPLETE');
  });

  test('a run ID that is not a number is a usage error', () => {
    expect(() => run(['abc'], () => ({ code: 0, stdout: '', stderr: '' }))).toThrow('Usage');
  });
});
