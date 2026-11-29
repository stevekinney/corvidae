import { afterEach, describe, expect, it, mock } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { passed, playwrightReport } from './playwright-report.test-support.ts';
import { runVisualRender } from './render-fixtures-ci.ts';
import type { ShardRecord } from './shard-merge.ts';
import type { UpdateRun } from './update-snapshots-docker.ts';

const SHA = 'a'.repeat(40);
const LOAD = { oneMinuteLoad: 1, logicalCpus: 4 };
const HOST_LOAD = { start: LOAD, end: LOAD };
const REPORT = playwrightReport([passed('fixture')]);
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'render-fixtures-ci-'));
  directories.push(directory);
  return directory;
}

function write(root: string, path: string, contents: string): void {
  const destination = join(root, path);
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, contents);
}

function harness(exitCode = 0) {
  const runDirectory = temporaryDirectory();
  const run: UpdateRun = {
    exitCode,
    sha: SHA,
    runDirectory,
    acceptBehaviouralFailures: false,
    forwarded: [],
    componentScope: 'all',
    results: undefined,
    hostLoad: HOST_LOAD,
  };
  const startRun = mock(async () => run);
  const stdout = mock(() => {});
  const stderr = mock(() => {});
  return {
    runDirectory,
    startRun,
    stdout,
    stderr,
    command: (...arguments_: string[]) => runVisualRender(arguments_, startRun, { stdout, stderr }),
  };
}

describe('render', () => {
  it.each([
    [],
    ['--shard=two/6'],
    ['--shard=0/6'],
    ['--shard=7/6'],
    ['--shard=1/0'],
    ['--shard=1/9007199254740992'],
    ['--shard', '2/6'],
    ['--shard=1/6', '--shard=2/6'],
  ])('refuses malformed shard options %j', async (...arguments_) => {
    const { command, startRun, stderr } = harness();
    const output = join(temporaryDirectory(), 'shard');
    expect(await command('render', ...arguments_, '--out', output)).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('--shard=<n>/<total>'));
    expect(startRun).not.toHaveBeenCalled();
    expect(existsSync(output)).toBe(false);
  });

  it('runs the requested capture shard and stages its images, report, and metadata', async () => {
    const { command, startRun, runDirectory } = harness(1);
    write(runDirectory, 'out/capture/chip/dark.png', 'image bytes');
    write(runDirectory, 'out/results.json', REPORT);
    write(runDirectory, 'out/manifest.json', '{}');
    const output = join(temporaryDirectory(), 'shard');
    expect(await command('render', '--shard=2/6', '--out', output)).toBe(0);
    expect(startRun).toHaveBeenCalledWith('capture', ['--shard=2/6']);
    expect(readFileSync(join(output, 'capture/chip/dark.png'), 'utf8')).toBe('image bytes');
    expect(readFileSync(join(output, 'results.json'), 'utf8')).toBe(REPORT);
    expect(existsSync(join(output, 'manifest.json'))).toBe(false);
    expect(JSON.parse(readFileSync(join(output, 'shard.json'), 'utf8'))).toEqual({
      shard: 2,
      total: 6,
      sha: SHA,
      exitCode: 1,
      hostLoad: HOST_LOAD,
    });
  });

  it('uses a separate source checkout when given one', async () => {
    const { command, startRun } = harness();
    const source = temporaryDirectory();
    const output = join(temporaryDirectory(), 'shard');
    expect(
      await command('render', '--shard=1/6', '--out', output, '--source-directory', source),
    ).toBe(0);
    expect(startRun).toHaveBeenCalledWith('capture', ['--shard=1/6'], source);
  });

  it('records the container exit even when it left no report', async () => {
    const { command } = harness(125);
    const output = join(temporaryDirectory(), 'shard');
    expect(await command('render', '--shard=2/6', '--out', output)).toBe(0);
    expect(existsSync(join(output, 'results.json'))).toBe(false);
    expect(JSON.parse(readFileSync(join(output, 'shard.json'), 'utf8')).exitCode).toBe(125);
  });

  it('exits 1 when the container cannot start', async () => {
    const { command, startRun, stderr } = harness();
    startRun.mockRejectedValueOnce(new Error('docker build failed'));
    const output = join(temporaryDirectory(), 'shard');
    expect(await command('render', '--shard=1/6', '--out', output)).toBe(1);
    expect(stderr).toHaveBeenCalledWith('docker build failed\n');
    expect(existsSync(output)).toBe(false);
  });
});

type ShardFixture = Partial<ShardRecord> & { path?: string; report?: string | null };

function writeShard(root: string, index: number, fixture: ShardFixture): void {
  const shard = join(root, `artifact-${index}`);
  const { path, report, ...overrides } = fixture;
  const record: ShardRecord = {
    shard: index,
    total: 2,
    sha: SHA,
    exitCode: 0,
    hostLoad: HOST_LOAD,
    ...overrides,
  };
  write(shard, 'shard.json', JSON.stringify(record));
  if (report !== null) write(shard, 'results.json', report ?? REPORT);
  write(shard, `capture/${path ?? `chip/fixture-${index}.png`}`, `shard ${index} image`);
}

describe('merge', () => {
  it.each([
    { name: 'no shards', fixtures: [], reason: 'No shard artifact' },
    { name: 'a missing shard', fixtures: [{}], reason: 'shard 2 of 2 is missing' },
    { name: 'different totals', fixtures: [{}, { total: 3 }], reason: 'disagree on their total' },
    { name: 'a repeat shard', fixtures: [{}, { shard: 1 }], reason: 'appears more than once' },
    { name: 'an out of range shard', fixtures: [{}, { shard: 3 }], reason: 'Invalid shard record' },
    {
      name: 'a different SHA',
      fixtures: [{}, { sha: 'b'.repeat(40) }],
      reason: 'shard 2 rendered commit',
    },
    { name: 'no report', fixtures: [{}, { report: null }], reason: 'shard 2 left no results.json' },
    {
      name: 'a malformed report',
      fixtures: [{}, { report: '{' }],
      reason: 'not a complete Playwright report',
    },
    {
      name: 'a duplicate image',
      fixtures: [{ path: 'chip/dark.png' }, { path: 'chip/dark.png' }],
      reason: 'shards 1 and 2 both rendered chip/dark.png',
    },
  ])('refuses $name before writing output', async ({ fixtures, reason }) => {
    const input = temporaryDirectory();
    const output = join(temporaryDirectory(), 'merged');
    fixtures.forEach((fixture, index) => writeShard(input, index + 1, fixture));
    const { command, stderr } = harness();
    expect(await command('merge', '--in', input, '--out', output, '--sha', SHA)).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(reason));
    expect(existsSync(output)).toBe(false);
  });

  it.each([0, 1])(
    'writes the union of images and verifies the recorded exit %i',
    async (exitCode) => {
      const input = temporaryDirectory();
      const output = join(temporaryDirectory(), 'merged');
      writeShard(input, 1, { path: 'chip/dark.png' });
      writeShard(input, 2, { path: 'nested/chip/light.png', exitCode });
      const { command, stdout, stderr } = harness();
      expect(await command('merge', '--in', input, '--out', output, '--sha', SHA)).toBe(0);
      expect(readFileSync(join(output, 'capture/chip/dark.png'), 'utf8')).toBe('shard 1 image');
      expect(readFileSync(join(output, 'capture/nested/chip/light.png'), 'utf8')).toBe(
        'shard 2 image',
      );
      expect(JSON.parse(readFileSync(join(output, 'run.json'), 'utf8'))).toEqual({
        sha: SHA,
        exitCode,
        shards: 2,
      });
      expect(stdout).toHaveBeenCalledWith(expect.stringContaining('Merged 2 fixture screenshots'));
      expect(await command('verify-run', '--in', output, '--sha', SHA)).toBe(exitCode);
      if (exitCode === 1) {
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining('aggregate exit code 1'));
      } else {
        expect(stderr).not.toHaveBeenCalled();
      }
    },
  );
});

describe('verify-run', () => {
  it.each([
    { name: 'missing report', report: undefined, reason: 'run.json' },
    { name: 'invalid JSON', report: '{', reason: 'run.json' },
    {
      name: 'missing shard count',
      report: JSON.stringify({ sha: SHA, exitCode: 0 }),
      reason: 'Invalid run record',
    },
    {
      name: 'invalid exit code',
      report: JSON.stringify({ sha: SHA, exitCode: '0', shards: 6 }),
      reason: 'Invalid run record',
    },
    {
      name: 'different commit',
      report: JSON.stringify({ sha: 'b'.repeat(40), exitCode: 0, shards: 6 }),
      reason: 'expected commit',
    },
  ])('refuses a $name', async ({ report, reason }) => {
    const directory = temporaryDirectory();
    if (report !== undefined) write(directory, 'run.json', report);
    const { command, stderr } = harness();
    expect(await command('verify-run', '--in', directory, '--sha', SHA)).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(reason));
  });
});

describe('compare-passes', () => {
  it('names every changed or missing image and exits 1', async () => {
    const a = temporaryDirectory();
    const b = temporaryDirectory();
    write(a, 'capture/chip/same.png', 'same');
    write(b, 'capture/chip/same.png', 'same');
    write(a, 'capture/chip/changed.png', 'before');
    write(b, 'capture/chip/changed.png', 'after!');
    write(a, 'capture/chip/only-a.png', 'left');
    write(b, 'capture/other/only-b.png', 'right');
    const { command, stderr } = harness();
    expect(await command('compare-passes', '--a', a, '--b', b)).toBe(1);
    expect(stderr).toHaveBeenCalledWith(
      'renders of one commit differ: nondeterminism\nchip/changed.png\nchip/only-a.png\nother/only-b.png\n',
    );
  });

  it('exits 0 for identical image sets regardless of metadata', async () => {
    const a = temporaryDirectory();
    const b = temporaryDirectory();
    write(a, 'capture/chip/light.png', 'light');
    write(b, 'capture/chip/light.png', 'light');
    write(a, 'run.json', 'metadata a');
    write(b, 'run.json', 'metadata b');
    const { command, stdout, stderr } = harness();
    expect(await command('compare-passes', '--a', a, '--b', b)).toBe(0);
    expect(stdout).toHaveBeenCalledWith(
      'Both passes captured 1 byte-identical fixture screenshots.\n',
    );
    expect(stderr).not.toHaveBeenCalled();
  });
});
