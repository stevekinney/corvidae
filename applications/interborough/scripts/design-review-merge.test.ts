import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  duplicatePaths,
  mergeShards,
  missingShards,
  runMerge,
  schemeGaps,
  type MergedEntry,
} from './design-review-merge.ts';

const entry = (overrides: Partial<MergedEntry> = {}): MergedEntry => ({
  source: 'home.spec.ts',
  world: 'sample-world',
  route: '/',
  state: 'ready',
  width: 1280,
  colorScheme: 'light',
  viewport: 'screens/home--sample-world--root--ready--1280--light.png',
  ...overrides,
});

describe('duplicatePaths', () => {
  test('finds two captures that resolve to the same file, and nothing else', () => {
    expect(
      duplicatePaths([entry(), entry({ state: 'other', viewport: 'screens/other.png' })]).size,
    ).toBe(0);
    const found = duplicatePaths([entry(), entry()]);
    expect([...found]).toEqual([['screens/home--sample-world--root--ready--1280--light.png', 2]]);
  });

  test('counts a whole-page file as a path too', () => {
    expect(
      duplicatePaths([
        entry({ full: 'screens/a.full.png' }),
        entry({ viewport: 'screens/b.png', full: 'screens/a.full.png' }),
      ]).get('screens/a.full.png'),
    ).toBe(2);
  });
});

describe('schemeGaps', () => {
  test('names a screen one scheme has and the other lacks', () => {
    const gaps = schemeGaps([
      entry(),
      entry({ colorScheme: 'dark' }),
      entry({ state: 'only-light', viewport: 'screens/x.png' }),
    ]);
    expect(gaps).toHaveLength(1);
    expect(gaps[0]).toContain('only-light');
    expect(gaps[0]).toContain('no dark capture');
  });

  test('has no gap when a run asked for one scheme only', () => {
    expect(
      schemeGaps([entry(), entry({ state: 'b', viewport: 'screens/b.png' })], ['light']),
    ).toEqual([]);
  });

  test('names a requested scheme that captured nothing, as when its server failed to start', () => {
    const gaps = schemeGaps(
      [entry(), entry({ state: 'b', viewport: 'screens/b.png' })],
      ['light', 'dark'],
    );
    expect(gaps).toEqual(['no dark capture: every dark shard captured nothing']);
  });
});

describe('missingShards', () => {
  test('names each planned shard no directory is for', () => {
    expect(
      missingShards(
        ['capture-1-light-1', 'capture-1-light-2', 'capture-1-dark-1'],
        ['light', 'dark'],
        2,
      ),
    ).toEqual(['dark shard 2']);
  });

  test('does not take shard 1 for shard 11', () => {
    expect(missingShards(['capture-1-light-11'], ['light'], 1)).toEqual(['light shard 1']);
    // A named capture plans one shard per scheme, so only that shard is expected.
    expect(missingShards(['c-light-6', 'c-dark-6'], ['light', 'dark'], [6])).toEqual([]);
    expect(missingShards(['c-light-6'], ['light', 'dark'], [6])).toEqual(['dark shard 6']);
  });
});

describe('mergeShards', () => {
  let root = '';
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'design-review-merge-'));
  });
  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function shard(name: string, entries: MergedEntry[], clean = true): Promise<void> {
    const directory = join(root, 'shards', name);
    await mkdir(join(directory, 'screens'), { recursive: true });
    await mkdir(join(directory, 'geometry'), { recursive: true });
    for (const item of entries) await writeFile(join(directory, item.viewport), 'png');
    await writeFile(
      join(directory, 'manifest.jsonl'),
      entries.map((item) => `${JSON.stringify(item)}\n`).join(''),
    );
    await writeFile(
      join(directory, 'summary.json'),
      JSON.stringify({ clean, captures: entries.length }),
    );
  }

  const dark = (): MergedEntry =>
    entry({
      colorScheme: 'dark',
      viewport: 'screens/home--sample-world--root--ready--1280--dark.png',
    });
  const merge = () =>
    mergeShards({
      shardsDirectory: join(root, 'shards'),
      out: join(root, 'merged'),
      schemes: ['light', 'dark'],
      shardCount: 1,
    });

  test('writes one manifest and a wide-first review order from every shard', async () => {
    const wideLight = entry({ width: 1920, viewport: 'screens/home-1920-light.png' });
    const wideDark = entry({
      width: 1920,
      colorScheme: 'dark',
      viewport: 'screens/home-1920-dark.png',
    });
    await shard('c-light-1', [entry(), wideLight]);
    await shard('c-dark-1', [dark(), wideDark]);
    const result = await merge();
    expect(result.problems).toEqual([]);
    expect(result.captures).toBe(4);
    const manifest = await readFile(join(root, 'merged', 'manifest.jsonl'), 'utf8');
    const lines = manifest.trim().split('\n');
    expect(lines).toHaveLength(4);
    const reviewOrder = await readFile(join(root, 'merged', 'review-order.jsonl'), 'utf8');
    expect(
      reviewOrder
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
    ).toEqual([wideLight, wideDark, entry(), dark()]);
    expect(
      await readFile(
        join(root, 'merged', 'screens', dark().viewport.slice('screens/'.length)),
        'utf8',
      ),
    ).toBe('png');
  });

  test('fails when a planned shard never uploaded, which is how a cut-short dark half hid', async () => {
    await shard('c-light-1', [entry()]);
    const result = await merge();
    expect(result.problems.join('\n')).toContain('dark shard 1 is missing');
  });

  test('fails when two shards wrote one file', async () => {
    await shard('c-light-1', [entry()]);
    await shard('c-dark-1', [dark(), entry()]);
    const result = await merge();
    expect(result.problems.join('\n')).toContain('claimed by 2 captures');
  });

  // COR-2943 AC4: a genuine duplicate producer stays a failure, and the failure names the path.
  test('retains the summary and marks a missing geometry file as a failure', async () => {
    const geometry = 'geometry/home-1280-light.json';
    await shard('c-light-1', [{ ...entry(), geometry }], false);
    await shard('c-dark-1', [dark()]);

    const result = await merge();

    expect(result.clean).toBe(false);
    expect(result.captures).toBe(2);
    expect(result.problems).toContain(
      `${geometry} is referenced by the manifest but missing from the merged capture`,
    );
    const summary = await Bun.file(join(root, 'merged', 'summary.json')).json();
    expect(summary.geometry).toMatchObject({ captures: 2, measured: 0 });
    expect(summary.problems).toEqual(result.problems);
  });

  test('names the screen and the geometry file two producers both wrote', async () => {
    const geometry = 'geometry/chat-list--sample-world--chats--first-use--375--dark.json';
    const first = dark();
    await shard('c-light-1', [entry()]);
    await shard('c-dark-1', [first]);
    await shard('c-dark-2', [first]);
    for (const name of ['c-dark-1', 'c-dark-2'])
      await writeFile(join(root, 'shards', name, geometry), '{}');
    const result = await merge();
    const text = result.problems.join('\n');
    expect(text).toContain(`${first.viewport} is claimed by 2 captures`);
    expect(text).toContain(`c-dark-2: ${geometry} could not be merged`);
  });

  const mergeCommand = (shardCount = 1) =>
    runMerge([
      '--out',
      join(root, 'merged'),
      '--schemes',
      'light,dark',
      '--shards',
      String(shardCount),
      join(root, 'shards'),
    ]);

  test('fails when a specification failed and keeps its diagnostic captures', async () => {
    await shard('c-light-1', [entry()], false);
    await shard('c-dark-1', [dark()]);
    expect(await mergeCommand()).toBe(1);
    const result = await Bun.file(join(root, 'merged', 'summary.json')).json();
    expect(result.problems).toEqual(['c-light-1 did not complete cleanly']);
    expect(result.clean).toBe(false);
    expect(await Bun.file(join(root, 'merged', entry().viewport)).text()).toBe('png');
  });

  test('allows a planned empty shard with a clean summary', async () => {
    await shard('c-light-1', []);
    await shard('c-dark-1', [dark()]);
    await shard('c-light-2', [entry()]);
    await shard('c-dark-2', []);
    expect(await mergeCommand(2)).toBe(0);
  });

  test('fails when nothing was captured', async () => {
    await shard('c-light-1', []);
    await shard('c-dark-1', []);
    const result = await merge();
    expect(result.problems).toContain('no capture was written by any shard');
  });

  const namedCommand = (...extra: string[]) =>
    runMerge([
      '--out',
      join(root, 'merged'),
      '--schemes',
      'light,dark',
      '--shards',
      '6',
      '--shard-indexes',
      '6',
      '--specification',
      'a.spec.ts',
      ...extra,
      join(root, 'shards'),
    ]);

  test('a named capture expects exactly its shard in each scheme and records the selection', async () => {
    await shard('c-light-6', [entry()]);
    await shard('c-dark-6', [dark()]);
    expect(await namedCommand('--case', 'one case')).toBe(0);
    const result = await Bun.file(join(root, 'merged', 'summary.json')).json();
    expect(result.selection).toEqual({
      specification: 'a.spec.ts',
      case: 'one case',
      shards: [6],
    });
    expect(result.shards.map((item: { name: string }) => item.name)).toEqual([
      'c-dark-6',
      'c-light-6',
    ]);
  });

  test('a named capture fails when either planned scheme is missing or unclean', async () => {
    await shard('c-light-6', [entry()]);
    expect(await namedCommand()).toBe(1);
    const missing = await Bun.file(join(root, 'merged', 'summary.json')).json();
    expect(missing.problems).toContain(
      'dark shard 6 is missing: its artifact was never uploaded or the leg never ran',
    );
    await rm(join(root, 'merged'), { recursive: true, force: true });
    await shard('c-dark-6', [dark()], false);
    expect(await namedCommand()).toBe(1);
    const unclean = await Bun.file(join(root, 'merged', 'summary.json')).json();
    expect(unclean.problems).toContain('c-dark-6 did not complete cleanly');
  });

  test('refuses a flag this revision does not read, and a selection without its specification', async () => {
    await shard('c-light-1', [entry()]);
    await shard('c-dark-1', [dark()]);
    expect(
      await runMerge([
        '--out',
        join(root, 'merged'),
        '--schemes',
        'light',
        '--shards',
        '1',
        '--other',
        'x',
        join(root, 'shards'),
      ]),
    ).toBe(2);
    expect(
      await runMerge([
        '--out',
        join(root, 'merged'),
        '--schemes',
        'light',
        '--shards',
        '1',
        '--shard-indexes',
        '1',
        join(root, 'shards'),
      ]),
    ).toBe(2);
  });
});
