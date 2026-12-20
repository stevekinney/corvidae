import { afterEach, describe, expect, it, mock } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { expectedScreenshotImages } from '../src/capture-inventory.ts';
import { containerCommand } from './docker-baseline-runner.ts';
import { type RendererRun } from './fixture-renderer.ts';
import {
  FIXTURE_RASTERIZATION_FLAG,
  FIXTURE_RASTERIZATION_RECEIPT,
  FIXTURE_RASTERIZATION_SWITCHES,
} from './historical-capture.ts';
import { passed, playwrightReport } from './playwright-report.test-support.ts';
import { runVisualRender } from './render-fixtures-ci.ts';
import type { ShardRecord } from './shard-merge.ts';

const SHA = 'a'.repeat(40);
const LOAD = { oneMinuteLoad: 1, logicalCpus: 4 };
const HOST_LOAD = { start: LOAD, end: LOAD };
const REPORT = playwrightReport([passed('fixture')]);
const EMPTY_REPORT = playwrightReport([]);
const directories: string[] = [];
/** A render made before partial raster was switched off: only the first switch, recorded alone. */
const SINGLE_SWITCH_RECEIPT = FIXTURE_RASTERIZATION_SWITCHES[0];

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

function harness(exitCode = 0, componentScope: RendererRun['componentScope'] = 'all') {
  const runDirectory = temporaryDirectory();
  const run: RendererRun = {
    exitCode,
    sha: SHA,
    runDirectory,
    componentScope,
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
    expect(await command('render', ...arguments_, '--out', output, '--components', 'all')).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining('--shard=<n>/<total>'));
    expect(startRun).not.toHaveBeenCalled();
    expect(existsSync(output)).toBe(false);
  });

  it('runs the requested capture shard and stages its images, report, and metadata', async () => {
    const { command, startRun, runDirectory } = harness(1);
    write(runDirectory, 'out/capture/chip/dark.png', 'image bytes');
    write(runDirectory, 'out/results.json', REPORT);
    write(runDirectory, 'out/manifest.json', '{}');
    write(runDirectory, `out/${FIXTURE_RASTERIZATION_RECEIPT}`, FIXTURE_RASTERIZATION_FLAG);
    const output = join(temporaryDirectory(), 'shard');
    expect(await command('render', '--shard=2/6', '--out', output, '--components', 'all')).toBe(0);
    expect(startRun).toHaveBeenCalledWith(['--shard=2/6'], undefined, '');
    expect(readFileSync(join(output, 'capture/chip/dark.png'), 'utf8')).toBe('image bytes');
    expect(readFileSync(join(output, 'results.json'), 'utf8')).toBe(REPORT);
    expect(existsSync(join(output, 'manifest.json'))).toBe(false);
    expect(JSON.parse(readFileSync(join(output, 'shard.json'), 'utf8'))).toEqual({
      shard: 2,
      total: 6,
      sha: SHA,
      exitCode: 1,
      hostLoad: HOST_LOAD,
      requestedScope: 'all',
      componentScope: 'all',
      chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
    });
  });

  it('uses a separate source checkout when given one', async () => {
    const { command, startRun } = harness();
    const source = temporaryDirectory();
    const output = join(temporaryDirectory(), 'shard');
    expect(
      await command(
        'render',
        '--shard=1/6',
        '--out',
        output,
        '--components',
        'all',
        '--source-directory',
        source,
      ),
    ).toBe(0);
    expect(startRun).toHaveBeenCalledWith(['--shard=1/6'], source, '');
  });

  it.each([[], ['--components', ''], ['--components', 'all,chip'], ['--components', 'chip/*']])(
    'refuses an omitted or invalid component selection %j',
    async (...scope) => {
      const { command, startRun, stderr } = harness();
      expect(
        await command(
          'render',
          '--shard=1/1',
          '--out',
          join(temporaryDirectory(), 'shard'),
          ...scope,
        ),
      ).toBe(1);
      expect(stderr).toHaveBeenCalled();
      expect(startRun).not.toHaveBeenCalled();
    },
  );

  it('keeps named capture and the historical helper overlay in the same archived command', () => {
    const outputDirectory = temporaryDirectory();
    const command = containerCommand(['--shard=6/6'], {
      componentScope: 'chip',
      historicalCapture: true,
      outputDirectory,
    });
    expect(command).toContain("--test-list > '/out/component-screenshots.txt'");
    expect(command.indexOf("--test-list > '/out/component-screenshots.txt'")).toBeLessThan(
      command.indexOf('CINDER_VISUAL_DIFF=capture'),
    );
    expect(command).toContain('docker-authenticity.ts');
    expect(command).toContain('cp /out/historical-capture-helper.ts');
    expect(command).toContain(
      "'--shard=6/6' '--test-list' '/out/component-screenshots.txt' '--pass-with-no-tests'",
    );
    expect(containerCommand(['--shard=6/6'])).not.toContain("'--pass-with-no-tests'");
    expect(command).toContain('> /out/expected-images.txt');
    expect(readFileSync(join(outputDirectory, 'component-screenshots.txt'), 'utf8')).toBe(
      'components-sweep.playwright.ts',
    );
  });

  it.each([1, 2, 3, 4, 5, 6])(
    'binds the named scope and source checkout to shard %i of six',
    async (shard) => {
      const { command, startRun, runDirectory } = harness(0, ['button', 'chip']);
      const source = temporaryDirectory();
      const output = join(temporaryDirectory(), 'shard');
      write(runDirectory, 'out/expected-images.txt', './button/dark.png\n');
      expect(
        await command(
          'render',
          `--shard=${shard}/6`,
          '--out',
          output,
          '--source-directory',
          source,
          '--components',
          'chip,button',
        ),
      ).toBe(0);
      expect(startRun).toHaveBeenCalledWith([`--shard=${shard}/6`], source, 'button,chip');
      expect(JSON.parse(readFileSync(join(output, 'shard.json'), 'utf8'))).toMatchObject({
        shard,
        total: 6,
        sha: SHA,
        exitCode: 0,
        hostLoad: HOST_LOAD,
        requestedScope: 'button,chip',
        componentScope: 'button,chip',
      });
      expect(readFileSync(join(output, 'expected-images.txt'), 'utf8')).toBe('./button/dark.png\n');
    },
  );

  it('records the container exit even when it left no report', async () => {
    const { command } = harness(125);
    const output = join(temporaryDirectory(), 'shard');
    expect(await command('render', '--shard=2/6', '--out', output, '--components', 'all')).toBe(0);
    expect(existsSync(join(output, 'results.json'))).toBe(false);
    expect(JSON.parse(readFileSync(join(output, 'shard.json'), 'utf8')).exitCode).toBe(125);
  });

  it('exits 1 when the container cannot start', async () => {
    const { command, startRun, stderr } = harness();
    startRun.mockRejectedValueOnce(new Error('docker build failed'));
    const output = join(temporaryDirectory(), 'shard');
    expect(await command('render', '--shard=1/6', '--out', output, '--components', 'all')).toBe(1);
    expect(stderr).toHaveBeenCalledWith('docker build failed\n');
    expect(existsSync(output)).toBe(false);
  });
});

type ShardFixture = Partial<ShardRecord> & {
  path?: string | null;
  report?: string | null;
  manifest?: string;
  requestedScope?: string;
  componentScope?: string;
  chromiumRasterizationFlag?: string;
};

function writeShard(root: string, index: number, fixture: ShardFixture): void {
  const shard = join(root, `artifact-${index}`);
  const { path, report, manifest, ...overrides } = fixture;
  const record = {
    shard: index,
    total: 2,
    sha: SHA,
    exitCode: 0,
    hostLoad: HOST_LOAD,
    requestedScope: 'all',
    componentScope: 'all',
    chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
    ...overrides,
  };
  write(shard, 'shard.json', JSON.stringify(record));
  if (report !== null) write(shard, 'results.json', report ?? REPORT);
  if (manifest !== undefined) write(shard, 'expected-images.txt', manifest);
  if (path !== null) {
    write(shard, `capture/${path ?? `chip/fixture-${index}.png`}`, `shard ${index} image`);
  }
}

describe('merge', () => {
  it('requires every declared screenshot even when all shard tests passed', async () => {
    const input = temporaryDirectory();
    const output = join(temporaryDirectory(), 'merged');
    const images = expectedScreenshotImages(
      [
        {
          name: 'Table',
          slug: 'table',
          route: '/table',
          fixtures: [
            {
              name: 'default',
              mode: 'direct',
              fixtureContentHash: 'fixture-source',
              category: 'visual-contract',
            },
          ],
        },
      ],
      'table',
    );
    const missing = images[0]!;
    const receipt = {
      path: null,
      manifest: `${images.join('\n')}\n`,
      requestedScope: 'table',
      componentScope: 'table',
    };
    writeShard(input, 1, receipt);
    writeShard(input, 2, receipt);
    for (const [index, image] of images.slice(1).entries()) {
      write(input, `artifact-${(index % 2) + 1}/capture/${image}`, 'rendered image');
    }
    const { command, stderr } = harness();
    const merge = ['merge', '--in', input, '--out', output, '--components', 'table', '--sha', SHA];
    expect(await command(...merge)).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(`Missing: ${missing}`));
    expect(existsSync(output)).toBe(false);

    write(input, `artifact-2/capture/${missing}`, 'rendered image');
    expect(await command(...merge)).toBe(0);
  });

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
      name: 'disagreeing expected image manifests',
      fixtures: [{ manifest: './chip/fixture-1.png\n' }, { manifest: './chip/fixture-2.png\n' }],
      reason: 'Shard expected image manifests are empty or disagree',
    },
    {
      name: 'a shard rendered with only the first Chromium switch',
      fixtures: [{}, { chromiumRasterizationFlag: SINGLE_SWITCH_RECEIPT }],
      reason: `Shard 2 has the wrong Chromium rasterization setting: expected ${JSON.stringify(FIXTURE_RASTERIZATION_FLAG)}, found ${JSON.stringify(SINGLE_SWITCH_RECEIPT)}`,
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
    expect(
      await command('merge', '--in', input, '--out', output, '--components', 'all', '--sha', SHA),
    ).toBe(1);
    expect(stderr).toHaveBeenCalledWith(expect.stringContaining(reason));
    expect(existsSync(output)).toBe(false);
  });

  it.each([
    { name: 'matched selection', status: 0 },
    {
      name: 'wrong recorded scope',
      componentScope: 'button',
      status: 1,
      reason: 'scope does not match',
    },
    {
      name: 'out-of-scope image',
      path: 'button/light.png',
      status: 1,
      reason: 'Unexpected: button/light.png',
    },
    {
      name: 'missing image',
      manifest: './chip/light.png\n./chip/dark.png\n',
      status: 1,
      reason: 'Missing: chip/light.png',
    },
    {
      name: 'unknown slug',
      requestedScope: 'unknown',
      status: 1,
      reason: 'No expected fixture screenshots for component unknown',
    },
    {
      name: 'empty image set',
      empty: true,
      status: 1,
      reason: 'No fixture screenshots were captured',
    },
  ])(
    'checks $name against the source manifest',
    async ({ componentScope, path, manifest, requestedScope = 'chip', empty, status, reason }) => {
      const input = temporaryDirectory();
      const output = join(temporaryDirectory(), 'merged');
      writeShard(input, 1, {
        total: 1,
        path: path ?? 'chip/dark.png',
        manifest: manifest ?? './chip/dark.png\n./button/light.png\n',
        requestedScope,
        componentScope: componentScope ?? requestedScope,
      });
      if (empty) rmSync(join(input, 'artifact-1', 'capture'), { recursive: true });
      const { command, stderr } = harness();
      expect(
        await command(
          'merge',
          '--in',
          input,
          '--out',
          output,
          '--sha',
          SHA,
          '--components',
          requestedScope,
        ),
      ).toBe(status);
      if (reason !== undefined) {
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining(reason));
        expect(existsSync(output)).toBe(false);
      } else {
        expect(JSON.parse(readFileSync(join(output, 'run.json'), 'utf8'))).toMatchObject({
          requestedScope: 'chip',
          componentScope: 'chip',
          imageCount: 1,
          chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
        });
        expect(readFileSync(join(output, 'expected-images.txt'), 'utf8')).toContain(
          'button/light.png',
        );
      }
    },
  );

  it.each([
    { name: 'a clean empty tail', tail: {}, status: 0 },
    {
      name: 'a truncated empty receipt',
      tail: { report: '{}' },
      reason: 'not a complete Playwright report',
    },
    { name: 'a missing report', tail: { report: null }, reason: 'shard 6 left no results.json' },
    {
      name: 'a changed manifest',
      tail: { manifest: '' },
      reason: 'manifests are empty or disagree',
    },
    { name: 'the wrong scope', tail: { componentScope: 'button' }, reason: 'scope does not match' },
    {
      name: 'a missing shard receipt',
      tail: {},
      missingReceipt: true,
      reason: 'left no shard.json',
    },
    {
      name: 'six clean empty reports',
      tail: {},
      emptySelection: true,
      reason: 'Playwright selected no tests',
    },
    {
      name: 'an empty shard that exited 1',
      tail: { exitCode: 1 },
      reason: 'Shard 6 selected no tests but exited 1',
    },
    {
      name: 'an empty shard with an error',
      tail: { report: playwrightReport([], ['setup failed']) },
      reason: 'setup failed',
    },
    {
      name: 'an empty shard with an image',
      tail: { path: 'chip/extra.png' },
      reason: 'Shard 6 selected no tests but exited 0 with 1 images',
    },
    { name: 'a self-consistent short set', tail: {}, total: 5, reason: 'Expected 6 shards' },
    {
      name: 'a selection with no images',
      tail: {},
      noImages: true,
      reason: 'No fixture screenshots were captured',
    },
  ])(
    'checks six named shards with $name',
    async ({ tail, status = 1, reason, total = 6, noImages, missingReceipt, emptySelection }) => {
      const input = temporaryDirectory();
      const output = join(temporaryDirectory(), 'merged');
      const scoped = {
        total,
        requestedScope: 'chip',
        componentScope: 'chip',
        manifest: './chip/dark.png\n./button/light.png\n',
      };
      writeShard(input, 1, {
        ...scoped,
        path: noImages || emptySelection ? null : 'chip/dark.png',
        report: emptySelection ? EMPTY_REPORT : REPORT,
      });
      for (let shard = 2; shard <= total; shard += 1) {
        writeShard(input, shard, {
          ...scoped,
          path: null,
          report: EMPTY_REPORT,
          ...(shard === 6 ? tail : {}),
        });
      }
      if (missingReceipt) rmSync(join(input, 'artifact-6', 'shard.json'));
      const { command, stderr } = harness();
      expect(
        await command(
          'merge',
          '--in',
          input,
          '--out',
          output,
          '--sha',
          SHA,
          '--shard-total',
          '6',
          '--components',
          'chip',
        ),
      ).toBe(status);
      if (reason !== undefined) {
        expect(stderr).toHaveBeenCalledWith(expect.stringContaining(reason));
        expect(existsSync(output)).toBe(false);
      } else {
        expect(await command('verify-run', '--in', output, '--sha', SHA)).toBe(0);
        expect(JSON.parse(readFileSync(join(output, 'run.json'), 'utf8'))).toMatchObject({
          shards: 6,
          componentScope: 'chip',
          imageCount: 1,
          chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
        });
      }
    },
  );

  it.each([0, 1])(
    'writes the union of images and verifies the recorded exit %i',
    async (exitCode) => {
      const input = temporaryDirectory();
      const output = join(temporaryDirectory(), 'merged');
      const manifest = './chip/dark.png\n./nested/chip/light.png\n';
      writeShard(input, 1, { path: 'chip/dark.png', manifest });
      writeShard(input, 2, { path: 'nested/chip/light.png', exitCode, manifest });
      const { command, stdout, stderr } = harness();
      expect(
        await command('merge', '--in', input, '--out', output, '--components', 'all', '--sha', SHA),
      ).toBe(0);
      expect(readFileSync(join(output, 'capture/chip/dark.png'), 'utf8')).toBe('shard 1 image');
      expect(readFileSync(join(output, 'capture/nested/chip/light.png'), 'utf8')).toBe(
        'shard 2 image',
      );
      expect(JSON.parse(readFileSync(join(output, 'run.json'), 'utf8'))).toEqual({
        sha: SHA,
        exitCode,
        shards: 2,
        requestedScope: 'all',
        componentScope: 'all',
        imageCount: 2,
        chromiumRasterizationFlag: FIXTURE_RASTERIZATION_FLAG,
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
    {
      name: 'wrong Chromium rasterization setting',
      report: JSON.stringify({
        sha: SHA,
        exitCode: 0,
        shards: 6,
        chromiumRasterizationFlag: '--disable-gpu-rasterization',
      }),
      reason: 'Chromium rasterization',
    },
    {
      name: 'run rendered with only the first Chromium switch',
      report: JSON.stringify({
        sha: SHA,
        exitCode: 0,
        shards: 6,
        chromiumRasterizationFlag: SINGLE_SWITCH_RECEIPT,
      }),
      reason: `expected ${JSON.stringify(FIXTURE_RASTERIZATION_FLAG)}, found ${JSON.stringify(SINGLE_SWITCH_RECEIPT)}`,
    },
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
