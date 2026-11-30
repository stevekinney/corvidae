import { expect } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { CiEvidenceObservation } from './ci-evidence.ts';
import { createDeliveryVerificationFixture } from './delivery-verification.test-support.ts';
import { prepareDeliveryVerification } from './delivery-verification.ts';
import { greenLanding, LANDING_RUN_ID, runsAnswer } from './landing-evidence.test-support.ts';
import { mergeGate } from './merge-gate.ts';
import type { Runner } from './process-runner.ts';
import { createScenarios } from './scenario.test-support.ts';
import type { SharedFailure } from './shared-failures.ts';

const BROWSER = 'Browser suites / chromium (1/2)';

let sandbox: string;
const scenarios = createScenarios({
  setUp: () => {
    const scratch = join(process.cwd(), 'tmp/chef/merge-gate-shared-failure-tests');
    mkdirSync(scratch, { recursive: true });
    sandbox = mkdtempSync(join(scratch, 'case-'));
  },
  tearDown: () => {
    rmSync(sandbox, { recursive: true, force: true });
  },
});

const RED = {
  state: 'failed' as const,
  id: LANDING_RUN_ID,
  attempt: 1,
  failedJobs: [BROWSER, 'Evidence aggregate'],
};

const ENTRY: SharedFailure = {
  job: BROWSER,
  evidence: { kind: 'run', runId: 9001 },
  tests: ['tests/e2e/a.spec.ts:1:1 › opens the page'],
  runId: LANDING_RUN_ID,
  attempt: 1,
};

/** A pull request merge world in which every check passes except that the head's run is red. */
function redWorld(head: string, base: string, tree: string, directory: string): Runner {
  const green: Runner = greenLanding((command) => {
    const [program, ...rest] = command;
    if (program === 'git') {
      if (rest[0] === 'rev-parse' && rest.includes('--git-common-dir'))
        return { code: 0, stdout: join(directory, '.git'), stderr: '' };
      if (rest[0] === 'fetch') return { code: 0, stdout: '', stderr: '' };
      if (rest[0] === 'merge-tree') return { code: 0, stdout: `${tree}\n`, stderr: '' };
      if (rest[0] === 'rev-parse')
        return { code: 0, stdout: `${rest[1] === 'HEAD' ? head : base}\n`, stderr: '' };
    }
    if (program === 'gh' && rest[0] === 'pr' && rest[1] === 'view')
      return {
        code: 0,
        stdout: JSON.stringify({
          headRefOid: head,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          state: 'OPEN',
        }),
        stderr: '',
      };
    if (program === 'gh' && rest[0] === 'api')
      return {
        code: 0,
        stdout: JSON.stringify({
          data: {
            repository: {
              pullRequest: {
                reviewThreads: {
                  totalCount: 0,
                  pageInfo: { hasNextPage: false, endCursor: null },
                  nodes: [],
                },
              },
            },
          },
        }),
        stderr: '',
      };
    if (program === 'gh' && rest[0] === 'run' && rest[1] === 'list')
      return { code: 0, stdout: '[{"conclusion":"success"}]', stderr: '' };
    throw new Error(`unexpected command ${command.join(' ')}`);
  });
  const [runsKey, runsReply] = Object.entries(
    runsAnswer('acme/widgets', head, [{ head_sha: head, conclusion: 'failure' }]),
  )[0]!;
  return (command, options) =>
    command.slice(1).join(' ') === runsKey ? runsReply : green(command, options);
}

/** The pull-request dry run of a request that records `entries`, with the provider reporting `observed`. */
async function dryRun(entries: SharedFailure[] | undefined, observed: CiEvidenceObservation) {
  const fixture = await createDeliveryVerificationFixture(undefined, {
    route: 'pull-request',
    landing: true,
    approved: false,
  });
  const request = {
    ...fixture.request,
    ...(entries === undefined ? {} : { sharedFailures: entries }),
  };
  const text = JSON.stringify(request);
  const verification = {
    file: fixture.verification.file,
    digest: createHash('sha256').update(text).digest('hex'),
    stateDirectory: fixture.verification.stateDirectory,
  };
  writeFileSync(verification.file, text);
  await prepareDeliveryVerification(
    verification,
    [fixture.assignment],
    { route: 'pull-request', action: 'merge' },
    { state: fixture.state },
  );
  const configPath = join(sandbox, 'config.json');
  writeFileSync(
    configPath,
    JSON.stringify({
      repository: 'acme/widgets',
      defaultBranch: 'main',
      worktreeRoots: { claude: '/c', codex: '/x' },
      manifestName: 'widgets',
      installCommand: 'true',
      gateCommand: 'true',
      affectedCheckCommand: 'true',
      mergeMethod: 'squash',
    }),
  );
  writeFileSync(join(sandbox, 'comment.md'), 'Accepted at the head.\n');
  return mergeGate(
    {
      configPath,
      pr: 12,
      worktree: fixture.directory,
      commentFile: join(sandbox, 'comment.md'),
      dryRun: true,
      verification,
    },
    {
      runner: redWorld(request.revision, request.base, request.integrationTree, fixture.directory),
      verification: {
        ...fixture.dependencies,
        ciProvider: { findRuns: async () => [observed] },
      },
    },
  );
}

scenarios.describe('the pull-request merge of a run red only on shared failures', () => {
  scenarios.scenario(
    'passes every check when each failed job has a recorded entry (AC2)',
    async () => {
      const report = await dryRun([ENTRY], RED);
      expect(report.failedStep).toBeNull();
    },
  );

  scenarios.scenario('refuses a failed job with no entry (AC2)', async () => {
    const report = await dryRun([ENTRY], {
      ...RED,
      failedJobs: [BROWSER, 'Unit tests (lane 3)', 'Evidence aggregate'],
    });
    expect(report.failedStep).toBe('verification');
    expect(report.detail).toContain('Unit tests (lane 3)');
  });

  scenarios.scenario('refuses a red run when the request records no entry (AC2)', async () => {
    const report = await dryRun(undefined, RED);
    expect(report.failedStep).toBe('verification');
  });
});

await scenarios.settled();
