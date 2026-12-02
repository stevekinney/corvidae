import { describe, expect, test } from 'bun:test';
import { rejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';
import { createGitHubCiEvidenceProvider } from './ci-evidence-github.ts';
import { ciEvidenceRequestKey, type CiEvidenceRequest } from './ci-evidence.ts';
import { createGitHubEvidenceTransport, type RawCommandTransport } from './evidence-provider.ts';
import { GitHubRateLimitError, rateLimitedRaw, rateLimitedRunner } from './github-rate-limit.ts';
import type { RunnerResult } from './process-runner.ts';

const NOW = Date.UTC(2026, 11, 1, 18, 0, 0);
const encode = (text: string) => new TextEncoder().encode(text);

/** `gh api --include` output for a failed request. */
const failure = (status: number, headers: string[], message: string): RunnerResult => ({
  code: 1,
  stdout: `HTTP/2.0 ${status} Error\n${headers.map((line) => `${line}\r\n`).join('')}\r\n{"message":"${message}"}`,
  stderr: `gh: ${message} (HTTP ${status})`,
});
const exhausted = failure(
  403,
  ['X-Ratelimit-Remaining: 0', `X-Ratelimit-Reset: ${NOW / 1000 + 607}`],
  'API rate limit exceeded',
);

/** A raw transport that answers each command with `response` and records it. */
function limitedTransport(response: (argv: string[]) => RunnerResult = () => exhausted) {
  const commands: string[][] = [];
  const raw: RawCommandTransport = {
    run(argv) {
      commands.push(argv);
      const result = response(argv);
      return {
        exitCode: result.code,
        stdout: encode(result.stdout),
        stderr: encode(result.stderr),
      };
    },
  };
  return { commands, raw };
}

const thrownBy = (action: () => unknown): unknown => {
  try {
    action();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('GitHub rate limits are recognized with their retry time (COR-3004)', () => {
  const read = (response: RunnerResult) =>
    rateLimitedRunner(
      () => response,
      () => NOW,
    )(['gh', 'api', 'repos/o/r']);
  const retryAt = (response: RunnerResult): string | undefined => {
    const error = thrownBy(() => read(response));
    expect(error).toBeInstanceOf(GitHubRateLimitError);
    return (error as GitHubRateLimitError).retryAt?.toISOString();
  };

  test.each([
    ['an exhausted 403', exhausted, '2026-12-01T18:10:07.000Z'],
    ['a 429 with retry-after', failure(429, ['Retry-After: 90'], 'x'), '2026-12-01T18:01:30.000Z'],
    ['a 403 with retry-after', failure(403, ['retry-after: 30'], 'x'), '2026-12-01T18:00:30.000Z'],
    [
      'retry-after over an exhausted reset',
      failure(403, ['Retry-After: 30', 'X-Ratelimit-Remaining: 0', 'X-Ratelimit-Reset: 1'], 'x'),
      '2026-12-01T18:00:30.000Z',
    ],
    ['a 429 with no headers to use', failure(429, [], 'x'), undefined],
    [
      'a reset that is not a number',
      failure(403, ['X-Ratelimit-Remaining: 0', 'X-Ratelimit-Reset: soon'], 'x'),
      undefined,
    ],
    [
      'a reset no date can hold',
      failure(403, ['X-Ratelimit-Remaining: 0', `X-Ratelimit-Reset: ${'9'.repeat(30)}`], 'x'),
      undefined,
    ],
    [
      'a secondary limit that names no time',
      failure(403, ['X-Ratelimit-Remaining: 4000'], 'You have exceeded a secondary rate limit'),
      undefined,
    ],
    [
      'a failure that printed no headers',
      { code: 1, stdout: '', stderr: 'gh: API rate limit exceeded (HTTP 403)' },
      undefined,
    ],
  ])('%s', (_name, response, expected) => {
    expect(retryAt(response)).toBe(expected);
  });

  test.each([
    ['a 403 that is not a rate limit', failure(403, ['X-Ratelimit-Remaining: 12'], 'Forbidden')],
    ['a 404', failure(404, ['X-Ratelimit-Remaining: 0'], 'Not Found')],
  ])('%s comes back as the failed result it was', (_name, response) => {
    const result = read(response);
    expect(result.code).toBe(1);
    expect(result.stderr).toBe(response.stderr);
  });

  test('a successful read asks for headers and returns only the body', () => {
    const commands: string[][] = [];
    const runner = rateLimitedRunner((command) => {
      commands.push(command);
      return { code: 0, stdout: 'HTTP/2.0 200 OK\nA: b\r\n\r\n{"id":1}', stderr: '' };
    });
    expect(runner(['gh', 'api', 'repos/o/r']).stdout).toBe('{"id":1}');
    expect(commands).toEqual([['gh', 'api', '--include', 'repos/o/r']]);
  });

  test('other commands and artifact bytes are passed through untouched', () => {
    const { commands, raw } = limitedTransport(() => ({ code: 0, stdout: 'bytes', stderr: '' }));
    const wrapped = rateLimitedRaw(raw);
    wrapped.run(['gh', 'workflow', 'run', 'design-review-capture.yml']);
    wrapped.run(['gh', 'api', 'repos/o/r/actions/artifacts/1/zip']);
    expect(commands).toEqual([
      ['gh', 'workflow', 'run', 'design-review-capture.yml'],
      ['gh', 'api', 'repos/o/r/actions/artifacts/1/zip'],
    ]);
  });
});

const identity = {
  repository: 'o/r',
  resource: 'issue:COR-1',
  base: 'a'.repeat(40),
  candidate: 'b'.repeat(40),
  integrationTree: 'c'.repeat(40),
  verificationPlanDigest: 'd'.repeat(64),
  workflow: 'Main',
  workflowPath: '.github/workflows/main.yml',
  workflowRevision: 'b'.repeat(40),
  event: 'workflow_dispatch' as const,
};
const request: CiEvidenceRequest = { ...identity, requestKey: ciEvidenceRequestKey(identity) };

describe('a rate limit ends the evidence reads (COR-3004)', () => {
  // spawn-free: `limitedTransport` answers every `gh` command in process.
  test('the provider stops at the first limited read', async () => {
    const { commands, raw } = limitedTransport();
    const provider = createGitHubCiEvidenceProvider({ repository: 'o/r', raw });
    expect(await rejectionOf(provider.findRuns(request))).toBeInstanceOf(GitHubRateLimitError);
    expect(commands).toHaveLength(1);
  });

  // spawn-free: `limitedTransport` answers every `gh` command in process.
  test('a failed run whose jobs are limited is not reported as an unexplained failure', async () => {
    const ok = (value: unknown) => ({ code: 0, stdout: JSON.stringify(value), stderr: '' });
    const run = {
      id: 7,
      event: 'workflow_dispatch',
      head_sha: request.candidate,
      path: request.workflowPath,
      name: 'Main',
      display_title: `P07 ${request.requestKey}`,
      run_attempt: 1,
      status: 'completed',
      conclusion: 'failure',
      workflow_id: 3,
      repository: { full_name: 'o/r' },
    };
    const { raw } = limitedTransport((argv) => {
      const path = argv.at(-1) ?? '';
      if (path.includes('/attempts/1/jobs')) return exhausted;
      if (path.includes('/workflows/main.yml/runs'))
        return ok({ total_count: 1, workflow_runs: [run] });
      return ok(run);
    });
    const provider = createGitHubCiEvidenceProvider({ repository: 'o/r', raw });
    expect(await rejectionOf(provider.findRuns(request))).toBeInstanceOf(GitHubRateLimitError);
  });

  // spawn-free: `limitedTransport` answers every `gh` command in process.
  test('the transport does not try a second endpoint for a limited first page', () => {
    const ok = {
      code: 0,
      stdout: JSON.stringify({ run_attempt: 1, repository: {}, name: 'Main' }),
      stderr: '',
    };
    const { commands, raw } = limitedTransport((argv) =>
      argv.at(-1)?.includes('/jobs') ? exhausted : ok,
    );
    const transport = createGitHubEvidenceTransport('o/r', raw);
    expect(thrownBy(() => transport.job(7, 'checks'))).toBeInstanceOf(GitHubRateLimitError);
    expect(commands.filter((argv) => argv.at(-1)?.includes('/jobs'))).toHaveLength(1);
  });
});
