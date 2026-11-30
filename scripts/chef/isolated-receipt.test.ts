import { describe, expect, test } from 'bun:test';

import { isolatedReceiptProblems, type DeliveryReceipt } from './isolated-receipt.ts';

const HEAD = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const SLOW = 'packages/bureau/src/http/ag-ui-conformance.slow.test.ts';
const INTEGRATION = 'scripts/chef/focused-checks.integration.test.ts';

const receipt = (overrides: Partial<DeliveryReceipt> = {}): DeliveryReceipt => ({
  commit: HEAD,
  clean: true,
  isolatedTests: [
    { path: SLOW, stage: 'tests:isolated' },
    { path: INTEGRATION, stage: 'tests:root:isolated' },
  ],
  stages: [
    { name: 'tests:isolated', exitCode: 0 },
    { name: 'tests:root:isolated', exitCode: 0 },
  ],
  ...overrides,
});

describe('isolatedReceiptProblems', () => {
  test('vouches for an edited slow test and an edited integration test on exit 0 at the delivered commit', () => {
    expect(isolatedReceiptProblems(receipt(), HEAD)).toEqual([]);
  });

  test('needs nothing when no isolated test was directly edited, and so adds no run', () => {
    expect(isolatedReceiptProblems(receipt({ isolatedTests: [], stages: [] }), HEAD)).toEqual([]);
  });

  test('an empty receipt from another commit or a dirty tree is not a pass for the delivered one', () => {
    const empty = { isolatedTests: [], stages: [] };
    expect(
      isolatedReceiptProblems(receipt({ ...empty, commit: OTHER, clean: false }), HEAD),
    ).toEqual([`the receipt is for ${OTHER}, not ${HEAD}`]);
    expect(isolatedReceiptProblems(receipt({ ...empty, commit: '' }), HEAD)).toHaveLength(1);
    expect(isolatedReceiptProblems(receipt({ ...empty, clean: false }), HEAD)).toEqual([
      `the working tree was not clean at ${HEAD}`,
    ]);
  });

  test('a failing stage is not a pass, and names the stage and its exit', () => {
    const failing = receipt({
      stages: [
        { name: 'tests:isolated', exitCode: 1 },
        { name: 'tests:root:isolated', exitCode: 0 },
      ],
    });
    expect(isolatedReceiptProblems(failing, HEAD)).toEqual([`${SLOW}: tests:isolated exited 1`]);
  });

  test.each([
    [
      'a missing stage',
      receipt({ stages: [{ name: 'tests:root:isolated', exitCode: 0 }] }),
      'no tests:isolated result',
    ],
    [
      'a planned stage with no exit code',
      receipt({
        stages: [
          { name: 'tests:isolated', exitCode: null },
          { name: 'tests:root:isolated', exitCode: 0 },
        ],
      }),
      'has no exit code',
    ],
    [
      'a killed stage',
      receipt({
        stages: [
          { name: 'tests:isolated', exitCode: null, signal: 'SIGTERM' },
          { name: 'tests:root:isolated', exitCode: 0 },
        ],
      }),
      'killed by SIGTERM',
    ],
    [
      'a hung stage',
      receipt({
        stages: [
          { name: 'tests:isolated', exitCode: null, hung: true },
          { name: 'tests:root:isolated', exitCode: 0 },
        ],
      }),
      'hung',
    ],
  ])('%s is not a pass', (_name, broken, reason) => {
    const problems = isolatedReceiptProblems(broken, HEAD);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain(SLOW);
    expect(problems[0]).toContain(reason);
  });

  test('a receipt from an earlier commit is not a pass for the delivered one', () => {
    const problems = isolatedReceiptProblems(receipt({ commit: OTHER }), HEAD);
    expect(problems).toHaveLength(2);
    expect(problems[0]).toContain(`not ${HEAD}`);
  });

  test('a receipt with no commit, or from a dirty tree, is not a pass', () => {
    expect(isolatedReceiptProblems(receipt({ commit: '' }), HEAD)).toHaveLength(2);
    expect(isolatedReceiptProblems(receipt({ clean: false }), HEAD)).toHaveLength(2);
  });

  test('a hosted pass for the delivered commit stands in for the local stage', () => {
    const noStage = receipt({
      isolatedTests: [{ path: SLOW, stage: 'tests:isolated' }],
      stages: [],
      hosted: [{ path: SLOW, commit: HEAD, result: 'passed', run: '123' }],
    });
    expect(isolatedReceiptProblems(noStage, HEAD)).toEqual([]);
  });

  test('a hosted pass for another commit does not stand in', () => {
    const stale = receipt({
      isolatedTests: [{ path: SLOW, stage: 'tests:isolated' }],
      stages: [],
      hosted: [{ path: SLOW, commit: OTHER, result: 'passed' }],
    });
    expect(isolatedReceiptProblems(stale, HEAD)).toHaveLength(1);
  });

  test('a failing hosted result cannot read as a pass, even beside a passing local stage', () => {
    const failed = receipt({
      hosted: [{ path: SLOW, commit: HEAD, result: 'failed', run: 'run 9' }],
    });
    expect(isolatedReceiptProblems(failed, HEAD)).toEqual([
      `${SLOW} failed in the hosted run run 9 at ${HEAD}`,
    ]);
  });

  test('malformed receipts and abbreviated commits never pass', () => {
    expect(isolatedReceiptProblems(undefined, HEAD)).toHaveLength(1);
    expect(isolatedReceiptProblems({}, HEAD)).toHaveLength(1);
    expect(isolatedReceiptProblems({ ...receipt(), isolatedTests: [{}] }, HEAD)).toHaveLength(1);
    expect(isolatedReceiptProblems(receipt(), 'aaaaaaa')).toHaveLength(1);
  });
});
