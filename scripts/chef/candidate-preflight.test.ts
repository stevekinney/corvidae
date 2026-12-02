import { describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import {
  candidatePreflight,
  OBJECT_READ_DEADLINE_MILLISECONDS,
  ON_DEMAND_RECOVERY_DOCUMENT,
  onDemandObjectReport,
  PREFLIGHT_DEADLINE_MILLISECONDS,
} from './candidate-preflight.ts';
import type { Runner } from './process-runner.ts';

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

function setup(
  options: {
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
  } = {},
) {
  const commands: string[][] = [];
  const warnings: string[] = [];
  const state = mkdtempSync(join(scratch, 'preflight-test-'));
  let current = trusted;
  const runner: Runner = (command) => {
    commands.push(command);
    const joined = command.join(' ');
    let stdout = '';
    if (options.dataless !== undefined && command[0] === 'find' && command.includes('+dataless'))
      return { code: 0, stdout: `${join(state, 'objects/ab/cdef')}\n`, stderr: '' };
    if (options.dataless !== undefined && command[1] === 'cat-file')
      return options.dataless === 'stalled'
        ? { code: 143, stdout: '', stderr: '', timedOut: true }
        : { code: 0, stdout: '', stderr: '' };
    if (joined === 'git rev-parse HEAD') stdout = head;
    else if (command[0] === 'gh' && command[1] === 'api' && command[2]?.includes('/compare/'))
      stdout = JSON.stringify({
        merge_base_commit: {
          sha: command[2]?.includes(`${trusted}...`) ? (options.divergent ? base : trusted) : base,
        },
      });
    else if (command[1] === 'rev-parse' && command[2] === '--git-common-dir') stdout = state;
    else if (
      command[0] === 'gh' &&
      command[1] === 'api' &&
      command.at(-1)?.includes('/actions/workflows/')
    )
      stdout = JSON.stringify([
        {
          total_count: options.empty ? 0 : 1,
          workflow_runs: options.empty
            ? []
            : [
                {
                  display_title: `Chef preflight ${options.wrong ? '0'.repeat(64) : binding}`,
                  head_sha: trusted,
                  head_branch: 'main',
                  event: 'workflow_dispatch',
                  status: options.status ?? 'completed',
                  conclusion: options.conclusion ?? 'success',
                },
              ],
        },
      ]);
    else if (command[0] === 'gh' && command[1] === 'api' && command[2]?.includes('/contents/'))
      stdout = JSON.stringify({
        sha: options.staleWorkflow && command[2]?.endsWith(trusted) ? base : 'e'.repeat(40),
      });
    else if (command[0] === 'gh' && command[1] === 'api' && command[2] === `repos/${repository}`)
      stdout = JSON.stringify({ default_branch: 'main' });
    else if (command[0] === 'gh' && command[1] === 'api')
      stdout = JSON.stringify({
        object: { sha: command[2]?.endsWith('/main') ? current : options.moved ? base : head },
      });
    return { code: 0, stdout, stderr: '' };
  };
  return {
    commands,
    warnings,
    state,
    advance: () => {
      current = 'f'.repeat(40);
    },
    run: () =>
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
      }),
  };
}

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
