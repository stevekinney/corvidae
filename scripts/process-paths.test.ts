import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  isInsideDirectory,
  parseMappedPaths,
  parseStatParent,
  type ProcessPathsHost,
  ProcessPathsUnavailable,
  readProcessPaths,
  usingInside,
  workingInside,
} from './process-paths.ts';

let sandbox = '';

beforeEach(() => {
  sandbox = realpathSync(mkdtempSync(join(tmpdir(), 'process-paths-')));
});

afterEach(() => {
  rmSync(sandbox, { recursive: true, force: true });
});

interface FakeProcess {
  pid: number;
  parent?: number;
  command?: string;
  cwd?: string;
  root?: string;
  exe?: string;
  fds?: string[];
  maps?: string;
}

/** A `/proc` tree under the sandbox whose links point where a kernel's would. */
function fakeProc(processes: FakeProcess[]): string {
  const proc = join(sandbox, 'proc');
  mkdirSync(proc);
  // Entries a real `/proc` has beside the processes.
  mkdirSync(join(proc, 'sys'));
  writeFileSync(join(proc, 'uptime'), '1.0 1.0\n');
  for (const item of processes) {
    const directory = join(proc, String(item.pid));
    mkdirSync(join(directory, 'fd'), { recursive: true });
    if (item.cwd !== undefined) symlinkSync(item.cwd, join(directory, 'cwd'));
    if (item.root !== undefined) symlinkSync(item.root, join(directory, 'root'));
    if (item.exe !== undefined) symlinkSync(item.exe, join(directory, 'exe'));
    for (const [index, target] of (item.fds ?? []).entries())
      symlinkSync(target, join(directory, 'fd', String(index)));
    writeFileSync(join(directory, 'comm'), `${item.command ?? 'sh'}\n`);
    writeFileSync(
      join(directory, 'stat'),
      `${item.pid} (${item.command ?? 'sh'}) S ${item.parent ?? 1} ${item.pid} 0\n`,
    );
    if (item.maps !== undefined) writeFileSync(join(directory, 'maps'), item.maps);
  }
  return proc;
}

function linuxHost(
  procRoot: string,
  ownPid = 100,
  ownWorkingDirectory = '/home/me',
): ProcessPathsHost {
  return { platform: 'linux', procRoot, ownPid, ownWorkingDirectory };
}

describe('isInsideDirectory', () => {
  test('is the directory or below it, never a sibling sharing its prefix', () => {
    expect(isInsideDirectory('/w/a', '/w/a')).toBe(true);
    expect(isInsideDirectory('/w/a/b/c', '/w/a')).toBe(true);
    expect(isInsideDirectory('/w/a-10', '/w/a')).toBe(false);
    expect(isInsideDirectory('/w', '/w/a')).toBe(false);
    expect(isInsideDirectory('/w/a/b', '/w/a/')).toBe(true);
  });
});

describe('parsers', () => {
  test('parseMappedPaths keeps file-backed mappings once, without the deleted mark', () => {
    const maps = [
      '00400000-00452000 r-xp 00000000 08:02 173521      /usr/bin/bun',
      '00651000-00652000 r--p 00051000 08:02 173521      /usr/bin/bun',
      '7f0000000000-7f0000001000 r--p 00000000 08:02 99 /w/a/node_modules/x y.node (deleted)',
      '7ffd4b9e1000-7ffd4ba02000 rw-p 00000000 00:00 0   [stack]',
      '7f1000000000-7f1000001000 rw-p 00000000 00:00 0 ',
    ].join('\n');
    expect(parseMappedPaths(maps)).toEqual(['/usr/bin/bun', '/w/a/node_modules/x y.node']);
  });

  test('parseStatParent reads the field after a command holding spaces and parentheses', () => {
    expect(parseStatParent('42 (my (odd) cmd) S 7 42 42 0')).toBe(7);
    expect(parseStatParent('')).toBe(0);
  });
});

describe('readProcessPaths on Linux', () => {
  test('lists each readable process with its working directory and held paths', () => {
    const worktree = join(sandbox, 'worktree');
    const proc = fakeProc([
      { pid: 100, command: 'bun', cwd: '/home/me' },
      {
        pid: 200,
        parent: 100,
        command: 'tail',
        cwd: '/',
        root: '/',
        exe: '/usr/bin/tail',
        fds: ['/dev/null', 'pipe:[123]', 'socket:[456]', `${worktree}/held.txt (deleted)`],
        maps: `00400000-00452000 r-xp 00000000 08:02 1 ${worktree}/addon.node\n`,
      },
      { pid: 300, command: 'sleep', cwd: `${worktree}/logs` },
      // Another user's process: nothing about it can be read.
      { pid: 400 },
    ]);
    const listing = readProcessPaths({ heldPaths: true }, linuxHost(proc));
    expect(listing.map((item) => item.pid).toSorted((a, b) => a - b)).toEqual([100, 200, 300]);
    const tail = listing.find((item) => item.pid === 200);
    expect(tail).toMatchObject({ pid: 200, parent: 100, command: 'tail', workingDirectory: '/' });
    // `readdir` of `fd/` comes back in the file system's order, not creation order.
    expect(tail?.heldPaths.toSorted()).toEqual(
      [
        '/',
        '/usr/bin/tail',
        '/dev/null',
        `${worktree}/held.txt`,
        `${worktree}/addon.node`,
      ].toSorted(),
    );
    expect(workingInside(worktree, listing).map((item) => item.pid)).toEqual([300]);
    expect(
      usingInside(worktree, listing)
        .map((item) => item.pid)
        .toSorted((a, b) => a - b),
    ).toEqual([200, 300]);
  });

  test('reads only working directories unless held paths are asked for', () => {
    const proc = fakeProc([
      { pid: 100, cwd: '/home/me' },
      { pid: 200, cwd: '/', fds: [join(sandbox, 'held.txt')] },
    ]);
    const listing = readProcessPaths({}, linuxHost(proc));
    expect(listing.every((item) => item.heldPaths.length === 0)).toBe(true);
  });
});

describe('readProcessPaths fails closed', () => {
  test('when /proc cannot be read', () => {
    expect(() => readProcessPaths({}, linuxHost(join(sandbox, 'missing')))).toThrow(
      ProcessPathsUnavailable,
    );
  });

  test('when the listing does not show this process at all', () => {
    const proc = fakeProc([{ pid: 200, cwd: '/' }]);
    expect(() => readProcessPaths({}, linuxHost(proc))).toThrow('does not show this process (100)');
  });

  test('when the listing shows this process working somewhere it does not', () => {
    const proc = fakeProc([{ pid: 100, cwd: '/elsewhere' }]);
    expect(() => readProcessPaths({}, linuxHost(proc))).toThrow('it shows /elsewhere');
  });

  test('when this process has no readable working directory', () => {
    const proc = fakeProc([{ pid: 100, exe: '/usr/bin/bun' }]);
    expect(() => readProcessPaths({ heldPaths: true }, linuxHost(proc))).toThrow(
      'it shows no working directory',
    );
  });

  test('on a platform it does not support', () => {
    expect(() => readProcessPaths({}, { ...linuxHost('/proc'), platform: 'win32' })).toThrow(
      'only Linux and macOS are supported',
    );
  });
});
