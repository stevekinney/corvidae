import { describe, expect, test } from 'bun:test';

import { rejectionOf } from '../../testing/testing/src/helpers/promise-outcome.ts';
import type { Runner } from './process-runner.ts';
import { run, UsageError, type WaitDependencies } from './wait-run.ts';

interface Script {
  statuses: string[];
  /** One `remaining reset` line per rate limit read; the last repeats. */
  limits?: string[];
  outcome?: object;
}

function scripted(script: Script): {
  dependencies: WaitDependencies;
  calls: string[];
  sleeps: number[];
} {
  const calls: string[] = [];
  const sleeps: number[] = [];
  const statuses = [...script.statuses];
  const limits = [...(script.limits ?? ['4000 9999'])];
  const runner: Runner = (command) => {
    const line = command.join(' ');
    calls.push(line);
    if (line.includes('rate_limit')) {
      const limit = limits.length > 1 ? limits.shift() : limits[0];
      return { code: 0, stdout: `${limit}\n`, stderr: '' };
    }
    const endpoint = command.at(-1) ?? '';
    const id = /runs\/(\d+)/.exec(endpoint)?.[1];
    if (!endpoint.includes('/jobs?'))
      return {
        code: 0,
        stdout: JSON.stringify({
          id: Number(id),
          run_attempt: 1,
          status: statuses.shift(),
          conclusion:
            statuses.length > 0
              ? null
              : script.outcome === undefined
                ? 'failure'
                : (script.outcome as { conclusion?: string }).conclusion,
        }),
        stderr: '',
      };
    const source = (script.outcome as { jobs?: { name: string; conclusion: string }[] } | undefined)
      ?.jobs ?? [
      { name: 'root', conclusion: 'success' },
      { name: 'browser', conclusion: 'failure' },
    ];
    return {
      code: 0,
      stdout: JSON.stringify({
        total_count: source.length,
        jobs: source.map((job, index) => ({
          ...job,
          id: index + 1,
          run_id: Number(id),
          run_attempt: 1,
        })),
      }),
      stderr: '',
    };
  };
  return {
    dependencies: {
      runner,
      sleep: async (seconds) => {
        sleeps.push(seconds);
      },
      now: () => 1000,
    },
    calls,
    sleeps,
  };
}

describe('wait-run', () => {
  test.each([
    ['unknown status', { id: 123, run_attempt: 1, status: 'mystery', conclusion: null }, undefined],
    [
      'unknown run conclusion',
      { id: 123, run_attempt: 1, status: 'completed', conclusion: 'mystery' },
      undefined,
    ],
    [
      'contradictory run',
      { id: 123, run_attempt: 1, status: 'queued', conclusion: 'success' },
      undefined,
    ],
    [
      'zero run identity',
      { id: 0, run_attempt: 1, status: 'completed', conclusion: 'success' },
      undefined,
    ],
    [
      'unknown job conclusion',
      { id: 123, run_attempt: 1, status: 'completed', conclusion: 'success' },
      {
        total_count: 1,
        jobs: [{ id: 1, run_id: 123, run_attempt: 1, name: 'job', conclusion: 'mystery' }],
      },
    ],
    [
      'zero job identity',
      { id: 123, run_attempt: 1, status: 'completed', conclusion: 'success' },
      {
        total_count: 1,
        jobs: [{ id: 0, run_id: 123, run_attempt: 1, name: 'job', conclusion: 'success' }],
      },
    ],
  ])('rejects %s immediately', async (_name, record, jobs) => {
    const calls: string[] = [];
    const sleeps: number[] = [];
    const runner: Runner = (command) => {
      const endpoint = command.at(-1) ?? '';
      calls.push(endpoint);
      return {
        code: 0,
        stderr: '',
        stdout: endpoint.includes('rate_limit')
          ? '4000 9999'
          : JSON.stringify(endpoint.includes('/jobs?') ? jobs : record),
      };
    };
    const error = await rejectionOf(
      run(['123'], {
        runner,
        now: () => 1000,
        sleep: async (seconds) => {
          sleeps.push(seconds);
          throw new Error('unexpected sleep');
        },
      }),
    );
    expect(error).toBeInstanceOf(UsageError);
    expect(sleeps).toEqual([]);
    expect(calls).toHaveLength(jobs === undefined ? 2 : 3);
  });

  test.each([
    'action_required',
    'cancelled',
    'failure',
    'neutral',
    'skipped',
    'stale',
    'timed_out',
    'startup_failure',
  ])('accepts terminal %s', async (conclusion) => {
    const { dependencies } = scripted({
      statuses: ['completed'],
      outcome: { conclusion, jobs: [{ name: 'job', conclusion }] },
    });
    const result = await run(['123'], dependencies);
    expect(result.code).toBe(1);
  });
  test('pins a completed attempt and reads all pages', async () => {
    const calls: string[] = [];
    const runner: Runner = (command) => {
      const endpoint = command.at(-1) ?? '';
      calls.push(endpoint);
      if (endpoint.includes('rate_limit')) return { code: 0, stdout: '4000 9999', stderr: '' };
      if (!endpoint.includes('/jobs?'))
        return {
          code: 0,
          stdout: JSON.stringify({
            id: 123,
            run_attempt: 2,
            status: 'completed',
            conclusion: 'success',
          }),
          stderr: '',
        };
      const page = endpoint.endsWith('page=1') ? 1 : 2;
      return {
        code: 0,
        stdout: JSON.stringify({
          total_count: 2,
          jobs: [
            { id: page, run_id: 123, run_attempt: 2, name: `job ${page}`, conclusion: 'success' },
          ],
        }),
        stderr: '',
      };
    };
    const result = await run(['123', '--json'], { runner, now: () => 1000, sleep: async () => {} });
    expect(result.code).toBe(0);
    expect(JSON.parse(result.output).jobs).toHaveLength(2);
    expect(calls.filter((call) => call.includes('/attempts/2/jobs'))).toHaveLength(2);
    expect(calls.filter((call) => call.endsWith('/runs/123'))).toHaveLength(1);
  });

  test.each([
    [
      'identity',
      { id: 124, run_attempt: 1, status: 'completed', conclusion: 'success' },
      undefined,
    ],
    [
      'attempt',
      { id: 123, run_attempt: 1, status: 'completed', conclusion: 'success' },
      {
        total_count: 1,
        jobs: [{ id: 1, run_id: 123, run_attempt: 2, name: 'job', conclusion: 'success' }],
      },
    ],
    [
      'missing',
      { id: 123, run_attempt: 1, status: 'completed', conclusion: 'success' },
      { total_count: 1, jobs: [] },
    ],
    [
      'duplicate',
      { id: 123, run_attempt: 1, status: 'completed', conclusion: 'success' },
      {
        total_count: 2,
        jobs: [
          { id: 1, run_id: 123, run_attempt: 1, name: 'a', conclusion: 'success' },
          { id: 1, run_id: 123, run_attempt: 1, name: 'b', conclusion: 'success' },
        ],
      },
    ],
  ])('rejects inconsistent %s evidence', async (_name, record, jobs) => {
    const runner: Runner = (command) => {
      const endpoint = command.at(-1) ?? '';
      return {
        code: 0,
        stderr: '',
        stdout: endpoint.includes('rate_limit')
          ? '4000 9999'
          : JSON.stringify(endpoint.includes('/jobs?') ? jobs : record),
      };
    };
    expect(
      await rejectionOf(run(['123'], { runner, now: () => 1000, sleep: async () => {} })),
    ).toBeInstanceOf(UsageError);
  });

  test.each([
    ['403 Retry-After: 30', 'HTTP/2 403\r\nRetry-After: 30\r\n\r\n', '1970-01-01T00:17:10.000Z'],
    [
      '403 exhausted',
      'HTTP/2 403\r\nX-RateLimit-Remaining: 0\r\nX-RateLimit-Reset: 1100\r\n\r\n',
      '1970-01-01T00:18:20.000Z',
    ],
    ['429 without timing', 'HTTP/2 429\r\n\r\n', 'no usable retry time'],
    ['403 permission', 'HTTP/2 403\r\n\r\n', 'unavailable'],
  ])('stops on %s', async (_name, response, message) => {
    let calls = 0;
    const sleeps: number[] = [];
    const runner: Runner = (command) => {
      calls++;
      if (command.includes('rate_limit')) return { code: 0, stdout: '4000 9999', stderr: '' };
      return { code: 1, stdout: response, stderr: '' };
    };
    const error = await rejectionOf(
      run(['123'], {
        runner,
        now: () => 1000,
        sleep: async (seconds) => {
          sleeps.push(seconds);
        },
      }),
    );
    expect(error).toBeInstanceOf(UsageError);
    expect((error as Error).message).toContain(message);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([]);
  });
  test('rejects a completed run without a conclusion', async () => {
    const { dependencies } = scripted({ statuses: ['completed'], outcome: { jobs: [] } });
    expect(await rejectionOf(run(['123'], dependencies))).toBeInstanceOf(UsageError);
  });
  test('polls status once per interval, then reads the conclusion and jobs once', async () => {
    const { dependencies, calls, sleeps } = scripted({
      statuses: ['queued', 'in_progress', 'completed'],
    });
    const result = await run(['123'], dependencies);
    expect(
      calls.filter((call) => call.includes('/actions/runs/') && !call.includes('/jobs?')),
    ).toHaveLength(3);
    expect(calls.filter((call) => call.includes('/jobs?'))).toHaveLength(1);
    expect(sleeps).toEqual([180, 180]);
    expect(result.code).toBe(1);
    expect(result.output).toBe('run 123: failure\n  root: success\n  browser: failure');
  });

  test('exits 0 for a successful run', async () => {
    const { dependencies } = scripted({
      statuses: ['completed'],
      outcome: { conclusion: 'success', jobs: [] },
    });
    const result = await run(['7', '--interval-seconds', '60'], dependencies);
    expect(result.code).toBe(0);
  });

  test('sleeps until the reset, then polls, when fewer than 500 calls remain', async () => {
    const { dependencies, sleeps } = scripted({
      statuses: ['completed'],
      limits: ['120 1600', '4000 9999'],
    });
    await run(['9'], dependencies);
    expect(sleeps).toEqual([605]);
  });

  test('does not poll status while the limit is low', async () => {
    const { dependencies, calls } = scripted({
      statuses: ['completed'],
      limits: ['0 1010'],
    });
    await run(['9'], dependencies);
    // The low reading is followed by a sleep and then the poll, never a poll without the sleep.
    expect(calls[0]).toContain('rate_limit');
    expect(calls[1]).toContain('/actions/runs/9');
  });

  test('refuses an interval under 60 seconds and a bad run id', async () => {
    const { dependencies } = scripted({ statuses: [] });
    const tooShort = await rejectionOf(run(['1', '--interval-seconds', '30'], dependencies));
    expect(tooShort).toBeInstanceOf(UsageError);
    const badId = await rejectionOf(run(['abc'], dependencies));
    expect(badId).toBeInstanceOf(UsageError);
  });

  test('a rate limit that cannot be read does not stop the wait', async () => {
    const { dependencies, calls } = scripted({ statuses: ['completed'] });
    const original = dependencies.runner;
    dependencies.runner = (command, options) =>
      command.includes('rate_limit')
        ? { code: 1, stdout: '', stderr: 'offline' }
        : original(command, options);
    const result = await run(['5'], dependencies);
    expect(result.code).toBe(1);
    expect(calls.length).toBeGreaterThan(0);
  });
});
