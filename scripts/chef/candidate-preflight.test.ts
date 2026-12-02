import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  candidatePreflight,
  OBJECT_READ_DEADLINE_MILLISECONDS,
  ON_DEMAND_RECOVERY_DOCUMENT,
  onDemandObjectReport,
  PREFLIGHT_DEADLINE_MILLISECONDS,
} from './candidate-preflight.ts';
import { GitHubRateLimitError } from './github-rate-limit.ts';
import { UsageError, type Runner, type RunnerResult } from './process-runner.ts';

const head = 'a'.repeat(40);
const base = 'b'.repeat(40);
const trusted = 'c'.repeat(40);
const request = 'd'.repeat(64);
const repository = 'owner/repository';
const binding = createHash('sha256')
  .update([repository, head, base, request, 'e'.repeat(40)].join(':'))
  .digest('hex');
const scratch = join(process.cwd(), 'tmp/chef/chef-exact-sha-preflight');
mkdirSync(scratch, { recursive: true });

const workflowPath = '.github/workflows/chef-candidate-preflight.yml';
const blobSha = 'e'.repeat(40);

/** A run as GitHub reports the preflight of this candidate, with any field replaced. */
const preflightRun = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 7001,
  repository: { full_name: repository },
  path: workflowPath,
  display_title: `Chef preflight ${binding}`,
  head_sha: trusted,
  head_branch: 'main',
  event: 'workflow_dispatch',
  status: 'completed',
  conclusion: 'success',
  ...overrides,
});

const answer = (stdout: string): RunnerResult => ({ code: 0, stdout, stderr: '' });
const printsRun =
  (url = `https://github.com/${repository}/actions/runs/7001`) =>
  () =>
    answer(`${url}\n`);

interface SetupOptions {
  conclusion?: string;
  status?: string;
  wrong?: boolean;
  moved?: boolean;
  empty?: boolean;
  staleWorkflow?: boolean;
  divergent?: boolean;
  /** The host platform; `linux` by default so the result never depends on the machine. */
  platform?: NodeJS.Platform;
  /** The object store holds a `dataless` object whose read returns or stalls. */
  dataless?: 'readable' | 'stalled';
  /** What `gh workflow run` answers; by default it prints no run URL. */
  dispatch?: () => RunnerResult;
  /** Runs before each command; a result it returns replaces the fake's answer. */
  intercept?: (command: string[], index: number) => RunnerResult | undefined;
}

function setup(options: SetupOptions = {}) {
  const commands: string[][] = [];
  const warnings: string[] = [];
  const state = mkdtempSync(join(scratch, 'preflight-test-'));
  let current = trusted;
  const runs = options.empty
    ? []
    : [
        preflightRun({
          ...(options.wrong ? { display_title: `Chef preflight ${'0'.repeat(64)}` } : {}),
          status: options.status ?? 'completed',
          conclusion: options.conclusion ?? 'success',
        }),
      ];
  const runner: Runner = (command) => {
    commands.push(command);
    const intercepted = options.intercept?.(command, commands.length - 1);
    if (intercepted !== undefined) return intercepted;
    const path = command.at(-1) ?? '';
    if (options.dataless !== undefined && command[0] === 'find' && command.includes('+dataless'))
      return answer(`${join(state, 'objects/ab/cdef')}\n`);
    if (options.dataless !== undefined && command[1] === 'cat-file')
      return options.dataless === 'stalled'
        ? { code: 143, stdout: '', stderr: '', timedOut: true }
        : answer('');
    if (command.join(' ') === 'git rev-parse HEAD') return answer(head);
    if (command[1] === 'rev-parse' && command[2] === '--git-common-dir') return answer(state);
    if (command[0] === 'gh' && command[1] === 'workflow') return options.dispatch?.() ?? answer('');
    if (command[0] !== 'gh' || command[1] !== 'api') return answer('');
    if (path.includes('/compare/'))
      return answer(
        JSON.stringify({
          merge_base_commit: {
            sha: path.includes(`${trusted}...`) ? (options.divergent ? base : trusted) : base,
          },
        }),
      );
    if (path.includes('/actions/workflows/'))
      return answer(JSON.stringify({ total_count: runs.length, workflow_runs: runs }));
    const single = /\/actions\/runs\/(\d+)$/.exec(path)?.[1];
    if (single !== undefined) {
      const found = runs.find((candidate) => String(candidate['id']) === single);
      return found === undefined
        ? { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }
        : answer(JSON.stringify(found));
    }
    if (path.includes('/contents/'))
      return answer(
        JSON.stringify({ sha: options.staleWorkflow && path.endsWith(trusted) ? base : blobSha }),
      );
    if (path === `repos/${repository}`) return answer(JSON.stringify({ default_branch: 'main' }));
    return answer(
      JSON.stringify({
        object: { sha: path.endsWith('/main') ? current : options.moved ? base : head },
      }),
    );
  };
  const run = (): void =>
    candidatePreflight({
      root: process.cwd(),
      base,
      head,
      branch: 'candidate',
      repository,
      request,
      runner,
      platform: options.platform ?? 'linux',
      warn: (message) => warnings.push(message),
    });
  const marker = join(state, 'chef-candidate-preflights', binding);
  return {
    commands,
    warnings,
    state,
    runs,
    marker,
    record: join(marker, 'run.json'),
    advance: () => {
      current = 'f'.repeat(40);
    },
    run,
    /** How one entry ended: `returned`, or what it threw. */
    attempt: (): unknown => {
      try {
        run();
        return 'returned';
      } catch (error) {
        return error;
      }
    },
    dispatches: () =>
      commands.filter((command) => command[0] === 'gh' && command[1] === 'workflow').length,
    /** The commands made after this call. */
    since: () => {
      const from = commands.length;
      return () => commands.slice(from);
    },
    cleanUp: () => rmSync(state, { recursive: true, force: true }),
  };
}

type Fixture = ReturnType<typeof setup>;

/** Runs `body` against a fresh fixture and removes its state afterwards. */
function using(options: SetupOptions, body: (fixture: Fixture) => void): void {
  const fixture = setup(options);
  try {
    body(fixture);
  } finally {
    fixture.cleanUp();
  }
}

const listings = (commands: string[][]) =>
  commands.filter((command) => command.at(-1)?.includes('/actions/workflows/'));
const said = (ended: unknown): string => (ended instanceof Error ? ended.message : String(ended));
const readsRun = (command: string[]) => command.at(-1)?.endsWith('/actions/runs/7001') === true;

/**
 * A fixture whose first entry recorded run 7001; `later` answers commands of the entries after it.
 */
function recorded(
  later: NonNullable<SetupOptions['intercept']> | undefined,
  body: (fixture: Fixture, after: () => string[][]) => void,
): void {
  let recording = true;
  using(
    { intercept: (command, index) => (recording ? undefined : later?.(command, index)) },
    (fixture) => {
      fixture.run();
      recording = false;
      body(fixture, fixture.since());
    },
  );
}

/** The entry fails closed: no history listing and no dispatch. */
function expectFailsClosed(fixture: Fixture, after: () => string[][]): void {
  expect(fixture.attempt()).toBeInstanceOf(UsageError);
  expect(listings(after())).toEqual([]);
  expect(fixture.dispatches()).toBe(0);
}

describe('a recorded preflight run ID is verified directly (COR-3004)', () => {
  test('a second entry reads that run and never lists the workflow history', () => {
    recorded(undefined, (fixture, after) => {
      fixture.run();
      expect(listings(after())).toEqual([]);
      expect(after().some(readsRun)).toBe(true);
      expect(fixture.dispatches()).toBe(0);
    });
  });

  test('the URL a dispatch prints is recorded, so no later entry lists', () => {
    using({ empty: true, dispatch: printsRun() }, (fixture) => {
      expect(fixture.run).toThrow('dispatched');
      fixture.runs.push(preflightRun({ status: 'in_progress', conclusion: null }));
      const after = fixture.since();
      expect(fixture.run).toThrow('pending');
      fixture.runs[0] = preflightRun();
      fixture.run();
      expect(listings(after())).toEqual([]);
      expect(fixture.dispatches()).toBe(1);
    });
  });

  test('a URL for another repository is not recorded', () => {
    const dispatch = printsRun('https://github.com/other/repository/actions/runs/7001');
    using({ empty: true, dispatch }, (fixture) => {
      expect(fixture.run).toThrow('dispatched');
      expect(existsSync(fixture.record)).toBe(false);
    });
  });

  test.each([
    ['repository', { repository: { full_name: 'other/repository' } }],
    ['workflow', { path: '.github/workflows/main.yml' }],
    ['request, candidate or base', { display_title: `Chef preflight ${'0'.repeat(64)}` }],
    ['event', { event: 'push' }],
    ['branch', { head_branch: 'candidate' }],
    ['run ID', { id: 7002 }],
    ['revision', { head_sha: 'not-a-sha' }],
  ])('a run whose %s differs fails closed', (_name, change) => {
    recorded(
      (command) => (readsRun(command) ? answer(JSON.stringify(preflightRun(change))) : undefined),
      expectFailsClosed,
    );
  });

  test.each([
    ['is missing', { code: 1, stdout: '', stderr: 'gh: Not Found (HTTP 404)' }],
    ['cannot be read', { code: 1, stdout: '', stderr: 'connection reset' }],
    ['is not JSON', answer('<html>')],
  ])('a recorded run that %s fails closed', (_name, response) => {
    recorded((command) => (readsRun(command) ? response : undefined), expectFailsClosed);
  });

  test('a recorded run whose trusted workflow revision differs fails closed', () => {
    recorded(
      (command) => {
        const path = command.at(-1) ?? '';
        return path.includes('/contents/') && path.endsWith(`?ref=${trusted}`)
          ? answer(JSON.stringify({ sha: base }))
          : undefined;
      },
      (fixture, after) => {
        fixture.advance();
        expectFailsClosed(fixture, after);
      },
    );
  });

  test.each([
    'repository',
    'workflow',
    'request',
    'candidate',
    'base',
    'workflowRevision',
    'runId',
  ])('a record whose %s was altered fails closed before reading any run', (field) => {
    recorded(undefined, (fixture, after) => {
      const saved = JSON.parse(readFileSync(fixture.record, 'utf8')) as Record<string, unknown>;
      writeFileSync(fixture.record, JSON.stringify({ ...saved, [field]: 'altered' }));
      expectFailsClosed(fixture, after);
      expect(after().some((command) => command.at(-1)?.includes('/actions/runs/'))).toBe(false);
    });
  });

  test('a record that is not JSON fails closed', () => {
    recorded(undefined, (fixture, after) => {
      writeFileSync(fixture.record, '{"runId":');
      expectFailsClosed(fixture, after);
    });
  });
});

describe('an uncertain preflight dispatch reconciles before any redispatch (COR-3004)', () => {
  /** A dispatch whose answer never arrived: GitHub may or may not have accepted it. */
  const uncertain: SetupOptions = {
    empty: true,
    dispatch: () => ({ code: 143, stdout: '', stderr: 'timed out\n', timedOut: true }),
  };

  test('a timed-out dispatch says it may have been sent', () => {
    using(uncertain, (fixture) => {
      const ended = said(fixture.attempt());
      expect(ended).toContain('may have been sent');
      expect(ended).not.toContain('nothing was dispatched');
    });
  });

  test('no matching run stays unresolved and sends nothing again', () => {
    using(uncertain, (fixture) => {
      fixture.attempt();
      expect(fixture.run).toThrow('pending or unresolved');
      expect(fixture.run).toThrow('pending or unresolved');
      expect(fixture.dispatches()).toBe(1);
      expect(existsSync(fixture.record)).toBe(false);
    });
  });

  test('a reservation that matches no run says what to look for and what to remove', () => {
    using(uncertain, (fixture) => {
      fixture.attempt();
      const ended = said(fixture.attempt());
      expect(ended).toContain(`Chef preflight ${binding}`);
      expect(ended).toContain(fixture.marker);
      rmSync(fixture.marker, { recursive: true });
      fixture.attempt();
      expect(fixture.dispatches()).toBe(2);
    });
  });

  test('one matching run is recorded from a list bounded by the reservation time', () => {
    using(uncertain, (fixture) => {
      fixture.attempt();
      fixture.runs.push(preflightRun());
      const after = fixture.since();
      fixture.run();
      expect(listings(after())).toHaveLength(1);
      expect(listings(after())[0]?.at(-1)).toContain('created=');
      const again = fixture.since();
      fixture.run();
      expect(listings(again())).toEqual([]);
      expect(fixture.dispatches()).toBe(1);
    });
  });

  test('several matching runs are ambiguous: nothing is recorded or sent', () => {
    using(uncertain, (fixture) => {
      fixture.attempt();
      fixture.runs.push(preflightRun(), preflightRun({ id: 7002 }));
      expect(fixture.run).toThrow('ambiguous');
      expect(existsSync(fixture.record)).toBe(false);
      expect(fixture.dispatches()).toBe(1);
    });
  });

  test('the history is read page by page until every run is accounted for', () => {
    const others = Array.from({ length: 100 }, (_value, index) =>
      preflightRun({ id: index + 1, display_title: 'Chef preflight other' }),
    );
    using(
      {
        intercept: (command) => {
          const path = command.at(-1) ?? '';
          if (!path.includes('/actions/workflows/')) return undefined;
          const page = path.includes('&page=2') ? [preflightRun()] : others;
          return answer(JSON.stringify({ total_count: 101, workflow_runs: page }));
        },
      },
      (fixture) => {
        fixture.run();
        expect(listings(fixture.commands)).toHaveLength(2);
      },
    );
  });

  test('an incomplete history fails closed', () => {
    using(
      {
        intercept: (command) => {
          const path = command.at(-1) ?? '';
          if (!path.includes('/actions/workflows/')) return undefined;
          const page = path.includes('&page=1') ? [preflightRun()] : [];
          return answer(JSON.stringify({ total_count: 3, workflow_runs: page }));
        },
      },
      (fixture) => {
        expect(fixture.run).toThrow('incomplete');
        expect(fixture.dispatches()).toBe(0);
      },
    );
  });
});

describe('concurrent preparations of one binding send at most one dispatch (COR-3004)', () => {
  // The preflight is synchronous, so another process can only act between two of its commands.
  // Each case re-enters the same binding at one of those points.
  let points = 0;
  using({ empty: true }, (fixture) => {
    fixture.attempt();
    points = fixture.commands.length;
  });

  test.each(Array.from({ length: points }, (_value, index) => index))(
    'a second preparation entering before command %p',
    (point) => {
      let nested = false;
      let second: (() => void) | undefined;
      using(
        {
          empty: true,
          dispatch: printsRun(),
          intercept: (_command, index) => {
            if (index === point && !nested) {
              nested = true;
              second?.();
            }
            return undefined;
          },
        },
        (fixture) => {
          second = () => void fixture.attempt();
          fixture.attempt();
          expect(nested).toBe(true);
          expect(fixture.dispatches()).toBe(1);
        },
      );
    },
  );

  test('a record for a different run written meanwhile is refused, never overwritten', () => {
    let write: (() => void) | undefined;
    using(
      {
        intercept: (command) => {
          if (command.at(-1)?.includes('/actions/workflows/')) write?.();
          return undefined;
        },
      },
      (fixture) => {
        // Another process records its run while this one reads the history.
        write = () => {
          mkdirSync(fixture.marker, { recursive: true });
          writeFileSync(
            fixture.record,
            JSON.stringify({
              version: 1,
              repository,
              workflow: workflowPath,
              request,
              candidate: head,
              base,
              workflowRevision: blobSha,
              runId: 9999,
            }),
          );
        };
        expect(fixture.run).toThrow('ambiguous');
        expect((JSON.parse(readFileSync(fixture.record, 'utf8')) as { runId: number }).runId).toBe(
          9999,
        );
      },
    );
  });
});

describe('a rate-limited read stops the preflight (COR-3004)', () => {
  const limited = (status: number, headers: string[], text: string): RunnerResult => ({
    code: 1,
    stdout: `HTTP/2.0 ${status} Error\n${headers.map((line) => `${line}\r\n`).join('')}\r\n{"message":"${text}"}`,
    stderr: `gh: ${text} (HTTP ${status})`,
  });
  const reset = Date.UTC(2026, 11, 1, 18, 10, 7) / 1000;
  const repositoryRead = (command: string[]) => command.at(-1) === `repos/${repository}`;

  test.each([
    [
      '403 with no calls remaining',
      limited(
        403,
        ['X-Ratelimit-Remaining: 0', `X-Ratelimit-Reset: ${reset}`],
        'API rate limit exceeded',
      ),
      'retry after 2026-12-01T18:10:07.000Z',
    ],
    ['429 with retry-after', limited(429, ['Retry-After: 60'], 'Too many'), 'retry after 2'],
    ['403 with retry-after', limited(403, ['Retry-After: 60'], 'Forbidden'), 'retry after 2'],
    [
      '403 with no reset header',
      limited(403, ['X-Ratelimit-Remaining: 0'], 'API rate limit exceeded'),
      'no usable retry time',
    ],
    [
      '429 with a malformed retry-after',
      limited(429, ['Retry-After: soon'], 'Too many'),
      'no usable retry time',
    ],
  ])('%s surfaces the retry time and sends nothing', (_name, response, expected) => {
    for (const empty of [true, false])
      using(
        { empty, intercept: (command) => (repositoryRead(command) ? response : undefined) },
        (fixture) => {
          const ended = fixture.attempt();
          expect(ended).toBeInstanceOf(GitHubRateLimitError);
          expect(said(ended)).toContain(expected);
          expect(fixture.commands.filter(repositoryRead)).toHaveLength(1);
          expect(repositoryRead(fixture.commands.at(-1) ?? [])).toBe(true);
          expect(fixture.dispatches()).toBe(0);
          expect(existsSync(fixture.marker)).toBe(false);
        },
      );
  });

  test('a 403 that is not a rate limit fails as any other read does', () => {
    const response = limited(403, ['X-Ratelimit-Remaining: 12'], 'Resource not accessible');
    using(
      { intercept: (command) => (repositoryRead(command) ? response : undefined) },
      (fixture) => {
        const ended = fixture.attempt();
        expect(ended).not.toBeInstanceOf(GitHubRateLimitError);
        expect(said(ended)).toContain('preflight failed');
      },
    );
  });
});

describe('hosted candidate preflight', () => {
  test('reuses the exact successful trusted workflow without executing candidate code', () => {
    const fixture = setup();
    try {
      fixture.run();
      expect(fixture.commands.every((command) => command[0] === 'git' || command[0] === 'gh')).toBe(
        true,
      );
      expect(fixture.commands.some((command) => command.join(' ') === 'git rev-parse HEAD')).toBe(
        false,
      );
      expect(
        fixture.commands.filter((command) => command[0] === 'gh' && command[1] === 'workflow'),
      ).toHaveLength(0);
    } finally {
      rmSync(fixture.state, { recursive: true, force: true });
    }
  });
  test('rejects moved candidates, failed, pending, and mismatched receipts', () => {
    for (const options of [
      { moved: true },
      { conclusion: 'failure' },
      { status: 'in_progress' },
      { wrong: true },
    ]) {
      const fixture = setup(options);
      try {
        expect(fixture.run).toThrow();
      } finally {
        rmSync(fixture.state, { recursive: true, force: true });
      }
    }
  });
  test('dispatches once and never duplicates while the provider is pending', () => {
    const fixture = setup({ empty: true });
    try {
      expect(fixture.run).toThrow('dispatched');
      expect(fixture.run).toThrow('pending or unresolved');
      expect(
        fixture.commands.filter((command) => command[0] === 'gh' && command[1] === 'workflow'),
      ).toHaveLength(1);
    } finally {
      rmSync(fixture.state, { recursive: true, force: true });
    }
  });
  test('reuses the pinned trusted workflow after an unrelated main commit', () => {
    const fixture = setup();
    try {
      fixture.run();
      fixture.advance();
      fixture.run();
      expect(
        fixture.commands.some((command) => command.at(-1)?.includes(`/compare/${trusted}...`)),
      ).toBe(true);
    } finally {
      rmSync(fixture.state, { recursive: true, force: true });
    }
  });
  test('rejects an old run whose workflow changed or whose commit left the default branch', () => {
    for (const options of [{ staleWorkflow: true }, { divergent: true }]) {
      const fixture = setup(options);
      try {
        fixture.advance();
        expect(fixture.run).toThrow();
      } finally {
        rmSync(fixture.state, { recursive: true, force: true });
      }
    }
  });
  describe('on-demand Git objects reach the preflight (COR-2939)', () => {
    /** What a run did: every command it made, how it ended and what it said. */
    const observe = (options: Parameters<typeof setup>[0]) => {
      const fixture = setup(options);
      try {
        let ended = 'returned';
        try {
          fixture.run();
        } catch (error) {
          ended = error instanceof Error ? error.message : String(error);
        }
        return { commands: fixture.commands, warnings: fixture.warnings, ended };
      } finally {
        rmSync(fixture.state, { recursive: true, force: true });
      }
    };

    test('on linux the preflight is byte-identical with and without a dataless store', () => {
      const without = observe({ platform: 'linux' });
      const withStore = observe({ platform: 'linux', dataless: 'stalled' });
      expect(withStore.ended).toBe(without.ended);
      expect(withStore.warnings).toEqual([]);
      expect(without.warnings).toEqual([]);
      // The store's own path differs per run; every other word of every command is the same.
      const words = (commands: string[][]) =>
        JSON.stringify(commands).replaceAll(/preflight-test-\w+/g, 'STATE');
      expect(words(withStore.commands)).toBe(words(without.commands));
    });

    test('on macOS a readable dataless store is reported and the preflight carries on', () => {
      const run = observe({ platform: 'darwin', dataless: 'readable' });
      expect(run.warnings).toHaveLength(1);
      expect(run.warnings[0]).toContain('on-demand Git objects');
      expect(run.warnings[0]).toContain(`a local object read returned`);
      expect(run.ended).toBe('returned');
    });

    test('on macOS a stalled dataless store stops the preflight naming the candidate before any remote read', () => {
      const run = observe({ platform: 'darwin', dataless: 'stalled' });
      expect(run.ended).toContain(`candidate ${head}`);
      expect(run.ended).toContain(`did not return within ${OBJECT_READ_DEADLINE_MILLISECONDS} ms`);
      expect(run.commands.some((command) => command[0] === 'gh')).toBe(false);
    });
  });
  describe('on-demand Git objects (COR-2939)', () => {
    const common = '/checkout/.git';
    const sample = `${common}/objects/ab/cdef`;
    /** A runner whose object store holds one file with the `dataless` flag, and whose reads stall. */
    const dataless = (stalls = true) => {
      const calls: { command: string[]; timeout: number | undefined }[] = [];
      const runner: Runner = (command, options) => {
        calls.push({ command, timeout: options?.timeoutMilliseconds });
        if (command.join(' ') === 'git rev-parse --git-common-dir')
          return { code: 0, stdout: `${common}\n`, stderr: '' };
        if (command[0] === 'find')
          return command.includes('+dataless')
            ? { code: 0, stdout: `${sample}\n`, stderr: '' }
            : { code: 0, stdout: '', stderr: '' };
        if (command[1] === 'cat-file')
          return stalls
            ? { code: 143, stdout: '', stderr: '', timedOut: true }
            : { code: 0, stdout: '', stderr: '' };
        return { code: 1, stdout: '', stderr: 'unexpected' };
      };
      return { runner, calls };
    };

    test('on macOS the report names the common directory and a bounded read that did not return', () => {
      const { runner, calls } = dataless();
      const found = onDemandObjectReport({ runner, root: '/checkout', platform: 'darwin' });
      expect(found?.blocked).toBe(true);
      const report = found?.message ?? '';
      expect(report).toContain(common);
      expect(report).toContain(sample);
      expect(report).toContain(`did not return within ${OBJECT_READ_DEADLINE_MILLISECONDS} ms`);
      expect(report).toContain(ON_DEMAND_RECOVERY_DOCUMENT);
      expect(calls.every((call) => call.timeout === OBJECT_READ_DEADLINE_MILLISECONDS)).toBe(true);
    });

    test('a readable store with a dataless object says the read returned', () => {
      const { runner } = dataless(false);
      const found = onDemandObjectReport({ runner, root: '/checkout', platform: 'darwin' });
      expect(found?.blocked).toBe(false);
      expect(found?.message).toContain('a local object read returned');
    });

    test('on linux the same runner produces no report and is never called', () => {
      const { runner, calls } = dataless();
      expect(
        onDemandObjectReport({ runner, root: '/checkout', platform: 'linux' }),
      ).toBeUndefined();
      expect(calls).toEqual([]);
    });

    test('a store with no dataless object produces no report', () => {
      const runner: Runner = (command) =>
        command[1] === 'rev-parse'
          ? { code: 0, stdout: `${common}\n`, stderr: '' }
          : { code: 0, stdout: '', stderr: '' };
      expect(
        onDemandObjectReport({ runner, root: '/checkout', platform: 'darwin' }),
      ).toBeUndefined();
    });
  });
  test('a stalled resolver fails the preflight at its deadline, naming the candidate, and dispatches nothing (COR-2929)', () => {
    const commands: string[][] = [];
    // A synchronous fake cannot hang: it answers as the real runner does at the deadline, and a
    // command started without one would never return, so it throws.
    const runner: Runner = (command, options) => {
      commands.push(command);
      if (options?.timeoutMilliseconds !== PREFLIGHT_DEADLINE_MILLISECONDS)
        throw new Error(`${command.join(' ')} started without a deadline`);
      return { code: 143, stdout: '', stderr: 'timed out\n', timedOut: true };
    };
    const stalled = () =>
      candidatePreflight({
        root: process.cwd(),
        base,
        head,
        branch: 'candidate',
        repository,
        request,
        runner,
        platform: 'linux',
      });
    expect(stalled).toThrow(`timed out after ${PREFLIGHT_DEADLINE_MILLISECONDS} ms`);
    expect(stalled).toThrow(`candidate ${head}`);
    expect(commands.every((command) => command[0] === 'gh' && command[1] === 'api')).toBe(true);
    expect(commands.some((command) => command[1] === 'workflow')).toBe(false);
  });
});
