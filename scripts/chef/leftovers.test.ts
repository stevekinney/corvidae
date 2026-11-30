import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ProcessPathsReader, ProcessPathsUnavailable } from '../process-paths.ts';
import {
  callerAncestors,
  findLeftovers,
  findLockProcesses,
  findWorktreeProcesses,
  parsePgrep,
  ProbeError,
  renderLeftovers,
  run,
  UsageError,
} from './leftovers.ts';
import type { Runner } from './process-runner.ts';

let sandbox: string;

beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), 'leftovers-'));
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

function fakeRunner(stdout: string, record?: string[][]): Runner {
  return (command) => {
    record?.push(command);
    return { code: stdout === '' ? 1 : 0, stdout, stderr: '', pid: 50 };
  };
}

/** A process listing of `entries`, each `[pid, command, working directory, held paths]`. */
function listing(
  ...entries: [pid: number, command: string, cwd: string | undefined, held?: string[]][]
): ProcessPathsReader {
  return () =>
    entries.map(([pid, command, workingDirectory, held]) => ({
      pid,
      parent: 1,
      command,
      workingDirectory,
      heldPaths: held ?? [],
    }));
}

const nothingListed = listing();

const unavailable: ProcessPathsReader = () => {
  throw new ProcessPathsUnavailable('cannot read /proc: ENOENT');
};

describe('parsers', () => {
  test('parsePgrep reads pid and command line', () => {
    expect(parsePgrep('123 bun /x/run-exclusively.ts validate\n456 sh -c y\n')).toEqual([
      { pid: 123, command: 'bun /x/run-exclusively.ts validate' },
      { pid: 456, command: 'sh -c y' },
    ]);
    expect(parsePgrep('')).toEqual([]);
  });

  test('caller ancestors exclude only the caller chain', () => {
    const parents = new Map([
      [10, 9],
      [9, 1],
      [11, 10],
      [12, 2],
    ]);
    expect(callerAncestors(10, (pid) => parents.get(pid))).toEqual(new Set([9]));
    expect(callerAncestors(11, (pid) => parents.get(pid))).toEqual(new Set([10, 9]));
  });
});

describe('lookups with a fake runner', () => {
  test('findLockProcesses asks pgrep for the pattern and drops this process', () => {
    const calls: string[][] = [];
    const found = findLockProcesses('^pattern', fakeRunner('5 a\n6 b\n', calls), 5);
    expect(calls).toEqual([['pgrep', '-fl', '^pattern']]);
    expect(found).toEqual([{ pid: 6, command: 'b' }]);
  });

  test('findLeftovers reports found only when something is there', () => {
    const empty = findLeftovers(
      { lockPattern: 'x', worktrees: [sandbox], pids: [999] },
      {
        runner: fakeRunner(''),
        isAlive: () => false,
        readProcessPaths: nothingListed,
      },
    );
    expect(empty.found).toBe(false);
    const lock = findLeftovers({ lockPattern: 'x' }, { runner: fakeRunner('7 held\n') });
    expect(lock.found).toBe(true);
    const alive = findLeftovers({ pids: [1] }, { runner: fakeRunner(''), isAlive: () => true });
    expect(alive.found).toBe(true);
  });

  test('no lock pattern means no pgrep call', () => {
    const calls: string[][] = [];
    findLeftovers({}, { runner: fakeRunner('', calls) });
    expect(calls).toEqual([]);
  });
});

describe('run', () => {
  test('exits 0 when nothing is found', () => {
    const result = run(['--worktree', sandbox, '--pids', '999999999'], {
      runner: fakeRunner(''),
      isAlive: () => false,
      readProcessPaths: nothingListed,
    });
    expect(result.code).toBe(0);
    expect(result.output).toContain('pids alive: none');
    expect(result.output).toContain('Nothing found.');
  });

  test('reads the lock pattern from a configuration', () => {
    const configPath = join(sandbox, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({
        repository: 'o/n',
        defaultBranch: 'main',
        worktreeRoots: { claude: '/a', codex: '/b' },
        manifestName: 'n',
        installCommand: 'i',
        gateCommand: 'g',
        affectedCheckCommand: 'a',
        lockPattern: '^held',
        mergeMethod: 'squash',
      }),
    );
    const calls: string[][] = [];
    const result = run(['--config', configPath], { runner: fakeRunner('42 held thing\n', calls) });
    expect(calls[0]).toEqual(['pgrep', '-fl', '^held']);
    expect(result.code).toBe(1);
    expect(result.output).toContain('42 held thing');
  });

  test('rejects bad usage', () => {
    expect(() => run(['--pids', 'abc'])).toThrow(UsageError);
    expect(() => run(['stray'])).toThrow(UsageError);
    expect(() => run(['--bogus'])).toThrow(UsageError);
  });

  test('renderLeftovers is compact', () => {
    const text = renderLeftovers({
      lockProcesses: [{ pid: 1, command: 'x'.repeat(300) }],
      worktrees: [{ path: '/w', processes: [{ pid: 2, command: 'bun' }] }],
      pids: [{ pid: 3, alive: false }],
      found: true,
    });
    expect(text.split('\n').length).toBeLessThanOrEqual(8);
    expect(text).toContain('...');
    expect(text).toContain('pids gone: 3');
  });
});

describe('findWorktreeProcesses', () => {
  const noCallers: Runner = () => ({ code: 1, stdout: '', stderr: '' });

  test('an empty listing means nothing is there', () => {
    expect(findWorktreeProcesses(sandbox, noCallers, 0, nothingListed)).toEqual([]);
  });

  test('sees a working directory, an open file, a mapped file and an executable inside', () => {
    const root = realpathSync(sandbox);
    const readPaths = listing(
      [10, 'sleep', join(root, 'logs')],
      [11, 'tail', '/', [join(root, 'held.txt')]],
      [12, 'bun', '/', [join(root, 'node_modules/addon.node')]],
      [13, 'turbo', '/', [join(root, 'node_modules/.bin/turbo')]],
      [14, 'zsh', `${root}-sibling`, [`${root}-sibling/file`]],
      [15, 'zsh', '/', ['/elsewhere']],
    );
    expect(findWorktreeProcesses(sandbox, noCallers, 0, readPaths)).toEqual([
      { pid: 10, command: 'sleep' },
      { pid: 11, command: 'tail' },
      { pid: 12, command: 'bun' },
      { pid: 13, command: 'turbo' },
    ]);
  });

  test('asks the listing for held paths, not only working directories', () => {
    const asked: unknown[] = [];
    findWorktreeProcesses(sandbox, noCallers, 0, (options) => {
      asked.push(options);
      return [];
    });
    expect(asked).toEqual([{ heldPaths: true }]);
  });

  test('does not report this process or a caller ancestor, but keeps an owned background child', () => {
    const calls: string[][] = [];
    const runner: Runner = (command) => {
      calls.push(command);
      if (command.at(-1) === '10') return { code: 0, stdout: '9\n', stderr: '' };
      if (command.at(-1) === '9') return { code: 0, stdout: '1\n', stderr: '' };
      return { code: 1, stdout: '', stderr: '' };
    };
    const root = realpathSync(sandbox);
    const readPaths = listing([9, 'zsh', root], [10, 'bun', root], [11, 'bun', root]);
    expect(findWorktreeProcesses(sandbox, runner, 10, readPaths)).toEqual([
      { pid: 11, command: 'bun' },
    ]);
    expect(calls.filter((call) => call[0] === 'ps')).toHaveLength(2);
  });

  test('an unreadable listing is unknown, not empty', () => {
    const error = (() => {
      try {
        findWorktreeProcesses(sandbox, noCallers, 0, unavailable);
      } catch (reason) {
        return reason;
      }
      return undefined;
    })();
    expect(error).toBeInstanceOf(ProbeError);
    expect((error as Error).message).toContain('could not list the processes using');
    expect((error as Error).message).toContain('cannot read /proc: ENOENT');
  });

  test('findLeftovers reports an unchecked worktree as found, with the reason', () => {
    const report = findLeftovers(
      { worktrees: [sandbox] },
      { runner: noCallers, readProcessPaths: unavailable },
    );
    expect(report.found).toBe(true);
    expect(report.worktrees[0]?.processes).toEqual([]);
    expect(report.worktrees[0]?.error).toContain('could not list the processes using');
    const text = renderLeftovers(report);
    expect(text).toContain('could not be checked');
    expect(text).toContain('Leftovers found.');
    expect(
      run(['--worktree', sandbox], { runner: noCallers, readProcessPaths: unavailable }).code,
    ).toBe(1);
  });
});
