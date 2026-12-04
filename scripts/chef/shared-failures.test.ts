import { describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { RunFailures } from './ci-compare.ts';
import type { CiEvidenceObservation } from './ci-evidence.ts';
import { renderDeliver, type DeliverReport } from './deliver.ts';
import { renderMemberCompletion, type CompletionRecord } from './delivery-completion.ts';
import { runControl } from './gate-run.ts';
import type { Runner } from './process-runner.ts';
import {
  acceptSharedFailures,
  parseSharedFailureArgument,
  renderSharedFailures,
  sharedFailureProblem,
  sharedFailureTransport,
  validateSharedFailures,
  type SharedFailure,
} from './shared-failures.ts';

const REPOSITORY = 'acme/widgets';
const BRANCH = 'cor-9-widgets';
const HEAD = 'a'.repeat(40);
const BROWSER = 'Browser suites / chromium (1/2)';
const TEST = 'tests/e2e/a.spec.ts:1:1 › opens the page';

const failedRun = (failedJobs: string[] | undefined): CiEvidenceObservation => ({
  state: 'failed',
  id: 100,
  attempt: 1,
  ...(failedJobs === undefined ? {} : { failedJobs }),
});

function runFailures(
  id: number,
  jobs: { name: string; tests?: string[]; steps?: string[]; unknown?: boolean }[],
  conclusion = 'failure',
): RunFailures {
  return {
    id: String(id),
    status: 'completed',
    conclusion,
    jobs: jobs.map((job) => ({
      name: job.name,
      tests: job.tests ?? [],
      steps: job.steps ?? [],
      unknown: job.unknown ?? false,
    })),
  };
}

const entry = (job: string, extra: Partial<SharedFailure> = {}): SharedFailure => ({
  job,
  evidence: { kind: 'run', runId: 200 },
  tests: [TEST],
  runId: 100,
  attempt: 1,
  ...extra,
});

let scratch: string;
function scratchDirectory(): string {
  const root = join(process.cwd(), 'tmp/chef/shared-failures-tests');
  mkdirSync(root, { recursive: true });
  scratch = mkdtempSync(join(root, 'case-'));
  return scratch;
}

/**
 * What `gate-run.ts control --json` writes: the result of `runControl` over a fake command whose
 * output is `output` (a Playwright failure heading for `TEST` unless given) in each failing tree.
 */
function controlFile(
  directory: string,
  options: { candidateFails: boolean; baseFails: boolean; output?: string },
): string {
  const output = options.output ?? `  1) [chromium] › ${TEST}`;
  const result = runControl(
    {
      candidate: 'candidate',
      base: 'base',
      command: 'the gate',
      iterations: 1,
      log: join(directory, 'control.tsv'),
    },
    {
      load: () => 0,
      runner: (_command, runnerOptions) => {
        const fails = runnerOptions?.cwd === 'base' ? options.baseFails : options.candidateFails;
        return { code: fails ? 1 : 0, stdout: fails ? output : '', stderr: '' };
      },
    },
  );
  const file = join(directory, 'control.json');
  writeFileSync(file, JSON.stringify(result));
  return file;
}

/** A `gh run view <id> --json headBranch,headSha` answer for the run each id maps to. */
function runnerFor(heads: Record<string, { headBranch: string; headSha: string }>): Runner {
  return (command) => {
    const id = command[3] ?? '';
    const head = heads[id];
    return head === undefined
      ? { code: 1, stdout: '', stderr: 'not found' }
      : { code: 0, stdout: JSON.stringify(head), stderr: '' };
  };
}

function accept(
  arguments_: string[],
  runs: Record<string, RunFailures>,
  observation: CiEvidenceObservation = failedRun([BROWSER, 'Evidence aggregate']),
  heads: Record<string, { headBranch: string; headSha: string }> = {
    '200': { headBranch: 'other-branch', headSha: 'b'.repeat(40) },
  },
) {
  return acceptSharedFailures(arguments_, {
    runner: runnerFor(heads),
    repository: REPOSITORY,
    branch: BRANCH,
    head: HEAD,
    observation,
    readRunFailures: (id) => {
      const found = runs[id];
      if (found === undefined) throw new Error(`no run ${id}`);
      return found;
    },
  });
}

describe('--shared-failure parsing', () => {
  test('splits a job name from its evidence at the last equals sign', () => {
    expect(parseSharedFailureArgument(`${BROWSER}=200`)).toEqual({ job: BROWSER, evidence: '200' });
    expect(parseSharedFailureArgument('shard=1=/tmp/control.json')).toEqual({
      job: 'shard=1',
      evidence: '/tmp/control.json',
    });
    expect(parseSharedFailureArgument('no-evidence')).toContain('is not <job name>=<evidence>');
    expect(parseSharedFailureArgument('job=')).toContain('is not <job name>=<evidence>');
  });
});

describe('accepting a shared failure (AC1)', () => {
  test('records a job another branch failed on the same tests, with the bound run and attempt', () => {
    const accepted = accept([`${BROWSER}=200`], {
      '100': runFailures(100, [{ name: BROWSER, tests: [TEST] }]),
      '200': runFailures(200, [{ name: BROWSER, tests: [TEST] }]),
    });
    expect(accepted).toEqual([
      {
        job: BROWSER,
        evidence: { kind: 'run', runId: 200 },
        tests: [TEST],
        runId: 100,
        attempt: 1,
      },
    ]);
  });

  test('records a control result in which the base fails on the job tests, pinning its digest', () => {
    const directory = scratchDirectory();
    try {
      const file = controlFile(directory, { candidateFails: true, baseFails: true });
      const [accepted] = accept([`${BROWSER}=${file}`], {
        '100': runFailures(100, [{ name: BROWSER, tests: [TEST] }]),
      });
      expect(accepted?.evidence).toMatchObject({ kind: 'control', file });
      expect(accepted?.evidence).toHaveProperty('sha256');
      expect(validateSharedFailures(accepted === undefined ? [] : [accepted])).toHaveLength(1);
      // A Bun suite: the control's bare `(fail)` name is the tail of the CI identity.
      const bun = 'cinder:test › scripts/x.test.ts › suite > case';
      const [bunAccepted] = accept(
        [
          `${BROWSER}=${controlFile(directory, { candidateFails: true, baseFails: true, output: '(fail) suite > case [3ms]' })}`,
        ],
        { '100': runFailures(100, [{ name: BROWSER, tests: [bun] }]) },
      );
      expect(bunAccepted?.tests).toEqual([bun]);
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });
});

describe('refusing evidence that does not show the same failure (AC3)', () => {
  const bound = runFailures(100, [{ name: BROWSER, tests: [TEST] }]);

  test('a control whose base passed', () => {
    const directory = scratchDirectory();
    try {
      const file = controlFile(directory, { candidateFails: true, baseFails: false });
      expect(() => accept([`${BROWSER}=${file}`], { '100': bound })).toThrow('base did not fail');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('a control whose base failed on other tests', () => {
    const directory = scratchDirectory();
    try {
      const file = controlFile(directory, {
        candidateFails: true,
        baseFails: true,
        output: '(fail) another [1ms]',
      });
      expect(() => accept([`${BROWSER}=${file}`], { '100': bound })).toThrow(
        'base did not fail on',
      );
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('a file that is no control result', () => {
    const directory = scratchDirectory();
    try {
      const file = join(directory, 'control.json');
      writeFileSync(file, JSON.stringify({ hello: 'world' }));
      expect(() => accept([`${BROWSER}=${file}`], { '100': bound })).toThrow(
        'not a gate-run.ts control --json result',
      );
      expect(() =>
        accept([`${BROWSER}=${join(directory, 'absent.json')}`], { '100': bound }),
      ).toThrow('cannot be read');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('a run whose job passed', () => {
    expect(() =>
      accept([`${BROWSER}=200`], {
        '100': bound,
        '200': runFailures(200, [{ name: 'Other job', tests: [TEST] }]),
      }),
    ).toThrow('did not fail in run 200');
  });

  test('a run that did not fail at all', () => {
    expect(() =>
      accept([`${BROWSER}=200`], {
        '100': bound,
        '200': runFailures(200, [], 'success'),
      }),
    ).toThrow('did not fail');
  });

  test('a run whose job failed on other test names', () => {
    expect(() =>
      accept([`${BROWSER}=200`], {
        '100': bound,
        '200': runFailures(200, [{ name: BROWSER, tests: ['tests/e2e/b.spec.ts:2:2 › other'] }]),
      }),
    ).toThrow('not on');
  });

  test('a run on the delivery branch or head, or the bound run itself', () => {
    const runs = { '100': bound, '200': runFailures(200, [{ name: BROWSER, tests: [TEST] }]) };
    expect(() =>
      accept([`${BROWSER}=200`], runs, undefined, {
        '200': { headBranch: BRANCH, headSha: 'b'.repeat(40) },
      }),
    ).toThrow('not on another branch');
    expect(() =>
      accept([`${BROWSER}=200`], runs, undefined, {
        '200': { headBranch: 'elsewhere', headSha: HEAD },
      }),
    ).toThrow('not on another branch');
    expect(() => accept([`${BROWSER}=100`], runs)).toThrow('the bound run itself');
  });

  test('a job that did not fail in the bound run, a bound run that is not red, and entries that leave a failed job uncovered', () => {
    const runs = { '100': bound, '200': runFailures(200, [{ name: BROWSER, tests: [TEST] }]) };
    expect(() => accept(['Lint=200'], runs)).toThrow('it did not fail in run 100');
    expect(() =>
      accept([`${BROWSER}=200`], runs, { state: 'pending', id: 100, attempt: 1 }),
    ).toThrow('needs a failed bound run');
    expect(() =>
      accept([`${BROWSER}=200`], runs, failedRun([BROWSER, 'Unit tests', 'Evidence aggregate'])),
    ).toThrow('no recorded shared failure: Unit tests');
  });

  test('a candidate with the shared test plus a new failed step is refused', () => {
    const withStep = runFailures(100, [
      { name: BROWSER, tests: [TEST], steps: ['bun run audit#2'] },
    ]);
    expect(() =>
      accept([`${BROWSER}=200`], {
        '100': withStep,
        '200': runFailures(200, [{ name: BROWSER, tests: [TEST] }]),
      }),
    ).toThrow('not on');
    // The same step failing in the evidence run covers it.
    expect(
      accept([`${BROWSER}=200`], {
        '100': withStep,
        '200': runFailures(200, [{ name: BROWSER, tests: [TEST], steps: ['bun run audit#2'] }]),
      }),
    ).toHaveLength(1);
  });

  test('a control for an unrelated test cannot cover a step-only failure', () => {
    const directory = scratchDirectory();
    try {
      const file = controlFile(directory, {
        candidateFails: true,
        baseFails: true,
        output: '(fail) unrelated > case [1ms]',
      });
      expect(() =>
        accept([`${BROWSER}=${file}`], {
          '100': runFailures(100, [{ name: BROWSER, steps: ['bun run audit#2'] }]),
        }),
      ).toThrow('a control cannot show');
      // Nor can a control cover a test failure beside a failed step.
      expect(() =>
        accept(
          [`${BROWSER}=${controlFile(directory, { candidateFails: true, baseFails: true })}`],
          {
            '100': runFailures(100, [{ name: BROWSER, tests: [TEST], steps: ['bun run audit#2'] }]),
          },
        ),
      ).toThrow('a control cannot show');
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test('failure records are compared by role: a step record counts, a launcher step does not', () => {
    const job = (extra: object[]) => ({
      name: BROWSER,
      tests: [TEST],
      steps: ['bun test#1'],
      unknown: false,
      failures: [{ kind: 'test', job: BROWSER, identity: TEST }, ...extra],
    });
    const runs = (candidate: object[]): Record<string, RunFailures> => ({
      '100': {
        id: '100',
        status: 'completed',
        conclusion: 'failure',
        jobs: [job(candidate) as never],
      },
      '200': {
        id: '200',
        status: 'completed',
        conclusion: 'failure',
        jobs: [job([]) as never],
      },
    });
    expect(accept([`${BROWSER}=200`], runs([]))).toHaveLength(1);
    expect(() =>
      accept(
        [`${BROWSER}=200`],
        runs([{ kind: 'step', job: BROWSER, command: 'bun audit', diagnostic: 'advisory' }]),
      ),
    ).toThrow('not on');
    expect(() => accept([`${BROWSER}=200`], runs([{ kind: 'unknown', job: BROWSER }]))).toThrow(
      'no identity',
    );
  });

  test('a job whose failure names no test cannot be matched', () => {
    expect(() =>
      accept([`${BROWSER}=200`], {
        '100': runFailures(100, [{ name: BROWSER }]),
        '200': runFailures(200, [{ name: BROWSER }]),
      }),
    ).toThrow('cannot be matched');
  });
});

describe('what a recorded entry covers (AC2)', () => {
  test('covers a red run whose failed jobs all have entries, with the aggregate failing too', () => {
    expect(
      sharedFailureProblem(failedRun([BROWSER, 'Evidence aggregate']), [entry(BROWSER)]),
    ).toBeUndefined();
  });

  test('refuses a failed job without an entry', () => {
    expect(
      sharedFailureProblem(failedRun([BROWSER, 'Unit tests', 'Evidence aggregate']), [
        entry(BROWSER),
      ]),
    ).toContain('Unit tests');
  });

  test('refuses an aggregate failing alone, an unreadable job list, and another run or attempt', () => {
    expect(sharedFailureProblem(failedRun(['Evidence aggregate']), [entry(BROWSER)])).toContain(
      'failed only at',
    );
    expect(sharedFailureProblem(failedRun(undefined), [entry(BROWSER)])).toContain(
      'could not be read',
    );
    expect(
      sharedFailureProblem({ state: 'failed', id: 101, attempt: 1, failedJobs: [BROWSER] }, [
        entry(BROWSER),
      ]),
    ).toContain('not run 101');
    expect(
      sharedFailureProblem({ state: 'failed', id: 100, attempt: 2, failedJobs: [BROWSER] }, [
        entry(BROWSER),
      ]),
    ).toContain('attempt 2');
  });

  test('refuses to cover a run with cancelled jobs and names them', () => {
    const problem = sharedFailureProblem(
      { ...failedRun([BROWSER]), unreadJobs: ['Interborough end-to-end (2/7)'] },
      [entry(BROWSER)],
    );
    expect(problem).toContain('Interborough end-to-end (2/7)');
    expect(problem).toContain('unread');
  });

  test('refuses a pending, cancelled or green observation', () => {
    expect(
      sharedFailureProblem({ state: 'canceled', id: 100, attempt: 1 }, [entry(BROWSER)]),
    ).toContain('not a failed run');
  });

  test('malformed entries are refused when a request loads', () => {
    expect(() => validateSharedFailures([])).toThrow('malformed');
    expect(() => validateSharedFailures([{ job: 'x' }])).toThrow('malformed');
    expect(() => validateSharedFailures([entry(BROWSER), entry(BROWSER)])).toThrow('malformed');
    expect(() => validateSharedFailures([entry(BROWSER), entry('Other', { runId: 101 })])).toThrow(
      'malformed',
    );
  });

  test('the transport reads only the covered run and jobs as green', () => {
    const base = {
      run: (id: number) => ({
        repository: REPOSITORY,
        revision: HEAD,
        status: 'completed',
        conclusion: 'failure',
        workflow: 'Main',
        workflowPath: '.github/workflows/main.yml',
        event: 'workflow_dispatch',
        attempt: id === 100 ? 1 : 2,
      }),
      job: (_id: number, name: string) => ({
        id: 1,
        name,
        status: 'completed',
        conclusion: 'failure',
        runtime: 'r',
        inventory: [],
        assertionPassed: null,
      }),
      artifact: () => ({ present: false, expired: false }),
    };
    const wrapped = sharedFailureTransport(base, [entry(BROWSER)]);
    expect(wrapped.run(100).conclusion).toBe('success');
    expect(wrapped.run(101).conclusion).toBe('failure');
    expect(wrapped.job(100, BROWSER).conclusion).toBe('success');
    expect(wrapped.job(100, 'Unit tests').conclusion).toBe('failure');
    expect(sharedFailureTransport(base, undefined)).toBe(base);
  });
});

describe('the report lists each accepted shared failure with its evidence (AC4)', () => {
  const entries: SharedFailure[] = [
    entry(BROWSER),
    entry('Browser suites / chromium (2/2)', {
      evidence: { kind: 'control', file: '/state/control.json', sha256: 'c'.repeat(64) },
    }),
  ];

  test('renderSharedFailures names the job, run and evidence', () => {
    const lines = renderSharedFailures(entries);
    expect(lines[0]).toContain(`${BROWSER} of run 100`);
    expect(lines[0]).toContain('run 200 on another branch');
    expect(lines[0]).toContain(TEST);
    expect(lines[1]).toContain('control /state/control.json (sha256 cccccccccccc)');
  });

  test('the delivery report prints them', () => {
    const plain: DeliverReport = {
      pr: 7,
      branch: null,
      merged: true,
      mergeCommit: 'f'.repeat(40),
      mergeable: 'MERGEABLE',
      mainHealthWarning: null,
      guardsAlreadyFailing: [],
      failedStep: null,
      detail: null,
      issues: [],
      acceptedReverts: [],
      leftOpen: [],
      worktree: null,
      swept: null,
      ledgerWarning: null,
    };
    const report: DeliverReport = { ...plain, sharedFailures: entries };
    const output = renderDeliver(report);
    expect(output).toContain(`shared failure accepted: ${BROWSER} of run 100`);
    expect(output).toContain('control /state/control.json');
    expect(renderDeliver(plain)).not.toContain('shared failure');
  });

  test('the completion comment lists them, and says nothing without any', () => {
    const record: CompletionRecord = {
      operationId: 'operation',
      runId: 'run',
      ownerId: 'owner',
      generation: 1,
      identifier: 'COR-1',
      assignmentDigest: 'a',
      planDigest: 'b',
      revision: HEAD,
      integrationTree: HEAD,
      requirements: [],
      records: [],
      requestedClose: true,
      track: true,
      eligible: true,
      remainingGates: [],
      changes: [],
      blockers: [],
    };
    const comment = renderMemberCompletion({ ...record, sharedFailures: entries }, 'f'.repeat(40));
    expect(comment).toContain('## Accepted shared failures');
    expect(comment).toContain(`shared failure accepted: ${BROWSER} of run 100`);
    expect(renderMemberCompletion(record, 'f'.repeat(40))).not.toContain('shared failure');
  });
});
