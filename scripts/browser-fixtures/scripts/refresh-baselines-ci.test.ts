import { afterEach, describe, expect, it } from 'bun:test';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { PNG } from 'pngjs';

import {
  LINUX_BASELINE_DIRECTORY,
  PROVENANCE_FILE_NAME,
  createBaselineProvenance,
  parseBaselineProvenance,
  type BaselineProvenance,
} from './baseline-provenance.ts';
import { passed, playwrightReport } from './playwright-report.test-support.ts';
import {
  SHARD_COUNT,
  appliedRunFromArtifact,
  mergeShards,
  renderRefusal,
  type BaselineShardRecord,
} from './refresh-baselines-ci.ts';
import { mergeSuiteResults, parseShardArgument } from './shard-merge.ts';
import { applyUpdateRun } from './update-snapshots-docker.ts';

const SHA = 'a'.repeat(40);
const LOAD = { oneMinuteLoad: 1, logicalCpus: 4 };
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { recursive: true, force: true });
});

function temporaryDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'refresh-baselines-ci-'));
  directories.push(directory);
  return directory;
}

function png(gray: number): Buffer {
  const image = new PNG({ width: 2, height: 2 });
  image.data.fill(gray);
  for (let index = 3; index < image.data.length; index += 4) image.data[index] = 255;
  return PNG.sync.write(image);
}

/** A file's bytes, typed as the PNG helper's, so the two compare. */
function bytes(path: string): Buffer {
  return readFileSync(path);
}

function provenance(overrides: Partial<BaselineProvenance> = {}): BaselineProvenance {
  return {
    ...createBaselineProvenance({
      componentScope: 'all',
      renderedSourceSha: SHA,
      playwrightVersion: '1.63.0',
      osCodename: 'jammy',
      architecture: 'arm64',
      dockerImageTag: 'corvidae-browser-fixtures:1.63.0-jammy-arm64',
      suiteExitCode: 0,
    }),
    ...overrides,
  };
}

type ShardFixture = {
  shard: number;
  total?: number;
  sha?: string;
  exitCode?: number;
  componentScope?: BaselineShardRecord['componentScope'];
  baselines?: Record<string, Buffer>;
  provenance?: BaselineProvenance | null;
  report?: string | null;
  manifest?: string;
};

/** One shard's artifact, laid out as `render` writes it. */
function writeShard(root: string, fixture: ShardFixture): void {
  const directory = join(root, `baseline-refresh-shard-${fixture.shard}`);
  const exitCode = fixture.exitCode ?? 0;
  mkdirSync(join(directory, 'linux'), { recursive: true });
  const baselines = fixture.baselines ?? {};
  for (const [path, bytes] of Object.entries(baselines)) {
    mkdirSync(dirname(join(directory, 'linux', path)), { recursive: true });
    writeFileSync(join(directory, 'linux', path), bytes);
  }
  writeFileSync(
    join(directory, 'regenerated.txt'),
    Object.keys(baselines)
      .map((path) => `${LINUX_BASELINE_DIRECTORY}/${path}\n`)
      .join(''),
  );
  if (fixture.provenance !== null) {
    writeFileSync(
      join(directory, 'linux', PROVENANCE_FILE_NAME),
      JSON.stringify(fixture.provenance ?? provenance({ suiteExitCode: exitCode })),
    );
  }
  if (fixture.report !== null) {
    writeFileSync(
      join(directory, 'results.json'),
      fixture.report ?? playwrightReport([passed(`shard ${fixture.shard}`)]),
    );
  }
  writeFileSync(join(directory, 'manifest.json'), fixture.manifest ?? '{"entries":[]}');
  const record: BaselineShardRecord = {
    shard: fixture.shard,
    total: fixture.total ?? 2,
    sha: fixture.sha ?? SHA,
    exitCode,
    componentScope: fixture.componentScope ?? 'all',
    hostLoad: { start: LOAD, end: LOAD },
  };
  writeFileSync(join(directory, 'shard.json'), JSON.stringify(record));
}

function twoShards(overrides: [Partial<ShardFixture>, Partial<ShardFixture>] = [{}, {}]) {
  const input = temporaryDirectory();
  writeShard(input, {
    shard: 1,
    baselines: { 'chip/light-desktop-primary.png': png(128) },
    ...overrides[0],
  });
  writeShard(input, {
    shard: 2,
    baselines: { 'chip/dark-desktop-primary.png': png(64) },
    ...overrides[1],
  });
  return { input, output: join(temporaryDirectory(), 'merged') };
}

describe('the render arguments (COR-2856)', () => {
  it('reads <n>/<total> and refuses anything else', () => {
    expect(parseShardArgument('--shard=2/6')).toEqual({ shard: 2, total: 6 });
    for (const bad of ['--shard=0/6', '--shard=7/6', '--shard=2', '--shard=a/6', '2/6']) {
      expect(() => parseShardArgument(bad)).toThrow();
    }
  });

  it('refuses a component scope, because the CI refresh renders the full set only', () => {
    expect(renderRefusal('chip')).toContain('CINDER_TEST_COMPONENTS');
    expect(renderRefusal('  ')).toBeUndefined();
    expect(renderRefusal(undefined)).toBeUndefined();
  });

  it('runs six shards', () => {
    expect(SHARD_COUNT).toBe(6);
  });
});

describe('merging shard reports (COR-2856)', () => {
  it('sums the counts and concatenates the lists in shard order', () => {
    const merged = mergeSuiteResults([
      playwrightReport([passed('one'), passed('two')]),
      playwrightReport([passed('three')]),
    ]);
    expect(merged.expected).toBe(3);
    expect(merged.selected).toBe(3);
    expect(merged.executed).toBe(3);
    expect(merged.notRun).toEqual([]);
  });

  it('throws on a truncated report, as the local refresh does', () => {
    expect(() => mergeSuiteResults([playwrightReport([passed('one')]), '{"suites": ['])).toThrow();
  });
});

describe('merging shards (COR-2856)', () => {
  it('writes one full-run output: the union, every report, and the combined exit code', async () => {
    const { input, output } = twoShards();
    const result = await mergeShards({ inDirectory: input, outDirectory: output, sha: SHA });
    expect(result).toEqual({ ok: true, exitCode: 0 });
    expect(bytes(join(output, 'out/linux/chip/light-desktop-primary.png'))).toEqual(png(128));
    expect(bytes(join(output, 'out/linux/chip/dark-desktop-primary.png'))).toEqual(png(64));
    expect(readFileSync(join(output, 'out/regenerated.txt'), 'utf8').trim().split('\n')).toEqual([
      `${LINUX_BASELINE_DIRECTORY}/chip/dark-desktop-primary.png`,
      `${LINUX_BASELINE_DIRECTORY}/chip/light-desktop-primary.png`,
    ]);
    expect(existsSync(join(output, 'out/shards/1/results.json'))).toBe(true);
    expect(existsSync(join(output, 'out/shards/2/results.json'))).toBe(true);
    expect(existsSync(join(output, 'out/results.json'))).toBe(false);
    expect(existsSync(join(output, 'out/manifest.json'))).toBe(true);
    const written = parseBaselineProvenance(
      readFileSync(join(output, 'out/linux', PROVENANCE_FILE_NAME), 'utf8'),
    );
    expect(written).toEqual(provenance({ suiteExitCode: 0 }));
    expect(JSON.parse(readFileSync(join(output, 'run.json'), 'utf8'))).toEqual({
      sha: SHA,
      exitCode: 0,
      shards: 2,
      hostLoad: { start: LOAD, end: LOAD },
    });
  });

  it('combines to exit 1 when any shard completed with failures', async () => {
    const { input, output } = twoShards([{}, { exitCode: 1 }]);
    expect(await mergeShards({ inDirectory: input, outDirectory: output, sha: SHA })).toEqual({
      ok: true,
      exitCode: 1,
    });
    const written = parseBaselineProvenance(
      readFileSync(join(output, 'out/linux', PROVENANCE_FILE_NAME), 'utf8'),
    );
    expect(written.suiteExitCode).toBe(1);
  });

  const refusals: [string, () => { input: string; output: string }, string][] = [
    [
      'a shard is missing',
      () => {
        const input = temporaryDirectory();
        writeShard(input, { shard: 1 });
        return { input, output: join(temporaryDirectory(), 'merged') };
      },
      'shard 2',
    ],
    ['the totals disagree', () => twoShards([{}, { total: 3 }]), 'total'],
    ['a shard rendered another commit', () => twoShards([{}, { sha: 'b'.repeat(40) }]), 'commit'],
    ['a shard was component-scoped', () => twoShards([{}, { componentScope: ['chip'] }]), 'scope'],
    ['a shard wrote no provenance', () => twoShards([{}, { provenance: null }]), 'provenance'],
    [
      'the provenance records disagree',
      () => twoShards([{}, { provenance: provenance({ playwrightVersion: '1.62.0' }) }]),
      'provenance',
    ],
    ['a shard exited neither 0 nor 1', () => twoShards([{}, { exitCode: 3 }]), 'exit'],
    ['the manifests differ', () => twoShards([{}, { manifest: '{"entries":[{}]}' }]), 'manifest'],
    [
      'two shards rendered the same baseline',
      () => twoShards([{}, { baselines: { 'chip/light-desktop-primary.png': png(128) } }]),
      'chip/light-desktop-primary.png',
    ],
    ['a shard left no report', () => twoShards([{}, { report: null }]), 'results.json'],
  ];

  for (const [name, setup, reason] of refusals) {
    it(`writes nothing when ${name}`, async () => {
      const { input, output } = setup();
      const result = await mergeShards({ inDirectory: input, outDirectory: output, sha: SHA });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.reason).toContain(reason);
      expect(existsSync(output)).toBe(false);
    });
  }
});

describe('applying a CI refresh (COR-2856)', () => {
  async function mergedArtifact(overrides?: [Partial<ShardFixture>, Partial<ShardFixture>]) {
    const { input, output } = twoShards(overrides);
    const result = await mergeShards({ inDirectory: input, outDirectory: output, sha: SHA });
    expect(result.ok).toBe(true);
    return output;
  }

  it('refuses an artifact rendered from another commit, copying nothing', async () => {
    const artifact = await mergedArtifact();
    const result = appliedRunFromArtifact(artifact, { head: 'b'.repeat(40), accept: false });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.reason).toContain('HEAD');
  });

  it('refuses a malformed shard report', async () => {
    const artifact = await mergedArtifact();
    writeFileSync(join(artifact, 'out/shards/2/results.json'), '{"suites": [');
    const result = appliedRunFromArtifact(artifact, { head: SHA, accept: false });
    expect(result.ok).toBe(false);
  });

  it('builds a full, unfiltered run over the artifact directory', async () => {
    const artifact = await mergedArtifact();
    const result = appliedRunFromArtifact(artifact, { head: SHA, accept: true });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.run.runDirectory).toBe(artifact);
    expect(result.run.componentScope).toBe('all');
    expect(result.run.forwarded).toEqual([]);
    expect(result.run.acceptBehaviouralFailures).toBe(true);
    expect(result.run.applyBelowThreshold).toBe(false);
    expect(result.run.sha).toBe(SHA);
    expect(result.run.results?.executed).toBe(2);
  });

  it('carries --apply-below-threshold into the run, as a local refresh does (COR-2697)', async () => {
    const artifact = await mergedArtifact();
    const result = appliedRunFromArtifact(artifact, {
      head: SHA,
      accept: false,
      applyBelowThreshold: true,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.run.applyBelowThreshold).toBe(true);
  });

  it('applies changed baselines and deletes genuine orphans, as a local full refresh does', async () => {
    const artifact = await mergedArtifact();
    const result = appliedRunFromArtifact(artifact, { head: SHA, accept: false });
    if (!result.ok) throw new Error(result.reason);

    const committed = temporaryDirectory();
    const working = temporaryDirectory();
    for (const root of [committed, working]) {
      const linux = join(root, LINUX_BASELINE_DIRECTORY);
      mkdirSync(join(linux, 'chip'), { recursive: true });
      writeFileSync(join(linux, 'chip/light-desktop-primary.png'), png(255));
      writeFileSync(join(linux, 'chip/dark-desktop-primary.png'), png(64));
      writeFileSync(join(linux, 'chip/light-desktop-orphan.png'), png(0));
      writeFileSync(join(linux, PROVENANCE_FILE_NAME), JSON.stringify(provenance()));
    }
    let printed = '';
    const exitCode = await applyUpdateRun(
      result.run,
      {
        baselineDirectory: join(working, LINUX_BASELINE_DIRECTORY),
        extractCommitted: (_sha, destination) => {
          const from = join(committed, LINUX_BASELINE_DIRECTORY);
          const to = join(destination, LINUX_BASELINE_DIRECTORY);
          mkdirSync(dirname(to), { recursive: true });
          cpSync(from, to, { recursive: true });
        },
      },
      { stdout: (text) => (printed += text), stderr: (text) => (printed += text) },
    );
    expect(exitCode).toBe(0);
    const linux = join(working, LINUX_BASELINE_DIRECTORY);
    expect(bytes(join(linux, 'chip/light-desktop-primary.png'))).toEqual(png(128));
    expect(existsSync(join(linux, 'chip/light-desktop-orphan.png'))).toBe(false);
    expect(printed).toContain('Applied 1 baselines and provenance.json; deleted 1 orphans');
  });
});
