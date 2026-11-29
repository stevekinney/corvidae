import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

import type { MergedEntry } from '../../applications/interborough/scripts/design-review-merge.ts';
import { diffCaptures, runDesignCaptureDiff } from './design-capture-diff.ts';

const beforeSha = 'a'.repeat(40);
const afterSha = 'b'.repeat(40);
const viewport = 'screens/home.png';

function entry(path = viewport): MergedEntry {
  return {
    source: 'home.spec.ts',
    route: '/',
    state: 'ready',
    width: 100,
    colorScheme: 'light',
    viewport: path,
  };
}

function image(width = 100, height = 100, color = [255, 255, 255, 255]): PNG {
  const png = new PNG({ width, height });
  png.data.fill(Buffer.from(color));
  return png;
}

async function writeImage(directory: string, path: string, png: PNG): Promise<void> {
  const destination = join(directory, path);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, PNG.sync.write(png));
}

async function writeManifest(directory: string, entries: readonly MergedEntry[]): Promise<void> {
  await writeFile(
    join(directory, 'manifest.jsonl'),
    entries.map((screen) => JSON.stringify(screen)).join('\n'),
  );
}

test('compares decoded images from in-memory readers and bounds every differing pixel', async () => {
  const before = image(5, 4, [255, 255, 255, 0]);
  const after = image(5, 4, [255, 255, 255, 0]);
  after.data[(1 * 5 + 1) * 4] = 0;
  after.data[(2 * 5 + 3) * 4 + 3] = 255;
  after.data[(2 * 5 + 3) * 4] = 0;
  const result = await diffCaptures(
    { screenKeys: ['in-memory.png'], readImage: () => before },
    { screenKeys: ['in-memory.png'], readImage: () => after },
  );
  expect(result.screens).toEqual([
    {
      viewport: 'in-memory.png',
      status: 'changed',
      changedPixels: 2,
      ratio: 0.1,
      boundingBox: { x: 1, y: 1, width: 3, height: 2 },
    },
  ]);
});

describe('design-capture-diff CLI', () => {
  let root: string;
  let before: string;
  let after: string;
  let reportPath: string;

  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'design-capture-diff-'));
    before = join(root, 'before');
    after = join(root, 'after');
    reportPath = join(root, 'report', 'diff-report.json');
    await Promise.all(
      [before, after].map(async (directory) => {
        await writeImage(directory, viewport, image());
        await writeManifest(directory, [entry()]);
      }),
    );
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  async function run(options: { beforeSha?: string; afterSha?: string; identical?: boolean } = {}) {
    let stderr = '';
    const code = await runDesignCaptureDiff(
      [
        '--before',
        before,
        '--after',
        after,
        '--before-sha',
        options.beforeSha ?? beforeSha,
        '--after-sha',
        options.afterSha ?? afterSha,
        '--out',
        dirname(reportPath),
        ...(options.identical === true ? ['--require-identical'] : []),
      ],
      (message) => {
        stderr += message;
      },
    );
    return { code, stderr };
  }

  async function report(): Promise<unknown> {
    return JSON.parse(await readFile(reportPath, 'utf8'));
  }

  async function expectRefusal(message: string, options?: Parameters<typeof run>[0]) {
    const result = await run(options);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(await Bun.file(reportPath).exists()).toBe(false);
    return result.stderr;
  }

  test('reports a palette shift that the baseline threshold ignores', async () => {
    const grey = image(100, 100, [244, 246, 249, 255]);
    const white = image();
    expect(pixelmatch(grey.data, white.data, undefined, 100, 100, { threshold: 0.1 })).toBe(0);
    await writeImage(before, viewport, grey);

    expect(await run()).toEqual({ code: 0, stderr: '' });
    expect(await report()).toEqual({
      beforeSha,
      afterSha,
      counts: { unchanged: 0, changed: 1, added: 0, removed: 0, resized: 0 },
      screens: [
        {
          viewport,
          status: 'changed',
          changedPixels: 10_000,
          ratio: 1,
          boundingBox: { x: 0, y: 0, width: 100, height: 100 },
        },
      ],
    });
  });

  test('accepts identical pixels and manifest fields in a different order with either flag setting', async () => {
    const { viewport: path, ...metadata } = entry();
    await writeManifest(after, [{ viewport: path, ...metadata }]);
    for (const identical of [false, true]) {
      expect(await run({ identical })).toEqual({ code: 0, stderr: '' });
      expect(await report()).toEqual({
        beforeSha,
        afterSha,
        counts: { unchanged: 1, changed: 0, added: 0, removed: 0, resized: 0 },
        screens: [{ viewport, status: 'unchanged' }],
      });
    }
  });

  test('classifies case-sensitive unmatched keys and pairs with unequal dimensions', async () => {
    const added = 'screens/Case.png';
    const removed = 'screens/case.png';
    await writeManifest(before, [entry(), entry(removed)]);
    await writeManifest(after, [entry(added), entry()]);
    await writeImage(before, removed, image());
    await writeImage(after, added, image());
    await writeImage(after, viewport, image(50, 200));

    expect(await run()).toEqual({ code: 0, stderr: '' });
    expect(await report()).toEqual({
      beforeSha,
      afterSha,
      counts: { unchanged: 0, changed: 0, added: 1, removed: 1, resized: 1 },
      screens: [
        { viewport: added, status: 'added' },
        { viewport: removed, status: 'removed' },
        { viewport, status: 'resized' },
      ],
    });
  });

  test('require-identical fails and names every non-unchanged viewport', async () => {
    const added = 'screens/added.png';
    const removed = 'screens/removed.png';
    const resized = 'screens/resized.png';
    const unchanged = 'screens/unchanged.png';
    await writeManifest(before, [entry(), entry(removed), entry(resized), entry(unchanged)]);
    await writeManifest(after, [entry(), entry(added), entry(resized), entry(unchanged)]);
    await writeImage(before, removed, image());
    await writeImage(before, resized, image());
    await writeImage(before, unchanged, image());
    await writeImage(after, added, image());
    await writeImage(after, resized, image(20, 20));
    await writeImage(after, unchanged, image());
    await writeImage(after, viewport, image(100, 100, [244, 246, 249, 255]));

    const result = await run({ identical: true });
    expect(result.code).toBe(1);
    expect(result.stderr.trim().split('\n')).toEqual([
      'captures differ though nothing that draws them changed: nondeterminism',
      added,
      viewport,
      removed,
      resized,
    ]);
  });

  test.each([
    ['before-sha', { beforeSha: 'A'.repeat(40) }],
    ['after-sha', { afterSha: 'b'.repeat(39) }],
    ['after-sha', { afterSha: `${afterSha}\n` }],
    ['after-sha', { afterSha: `${afterSha.slice(1)}\n` }],
    ['before-sha', { beforeSha: `${'a'.repeat(39)}g` }],
  ] as const)('rejects invalid %s values', async (name, options) => {
    await expectRefusal(name, options);
  });

  test.each(['before', 'after'] as const)('rejects a missing %s manifest', async (side) => {
    const manifest = join(side === 'before' ? before : after, 'manifest.jsonl');
    await rm(manifest);
    await expectRefusal(manifest);
  });

  test('removes a previous report before refusing a capture with a missing manifest', async () => {
    const outputDirectory = dirname(reportPath);
    const otherFile = join(outputDirectory, 'keep.txt');
    await mkdir(outputDirectory);
    await writeFile(reportPath, JSON.stringify({ afterSha: 'previous' }));
    await writeFile(otherFile, 'keep');
    const manifest = join(before, 'manifest.jsonl');
    await rm(manifest);

    await expectRefusal(manifest);
    expect(await readFile(otherFile, 'utf8')).toBe('keep');
  });

  test.each(['before', 'after'] as const)('rejects a missing %s viewport PNG', async (side) => {
    const directory = side === 'before' ? before : after;
    await rm(join(directory, viewport));
    await expectRefusal(join(directory, viewport));
  });

  test.each(['before', 'after'] as const)('rejects a missing unmatched %s PNG', async (side) => {
    const directory = side === 'before' ? before : after;
    const unmatched = 'screens/unmatched.png';
    await writeManifest(directory, [entry(), entry(unmatched)]);
    await expectRefusal(join(directory, unmatched));
  });

  test('rejects a missing full PNG referenced by otherwise matching manifests', async () => {
    const full = 'screens/home.full.png';
    await writeManifest(before, [{ ...entry(), full }]);
    await writeManifest(after, [{ ...entry(), full }]);
    await writeImage(before, full, image());
    await expectRefusal(join(after, full));
  });

  test.each([
    [{ clean: false }, 'clean'],
    [{ clean: true, coverage: { complete: false } }, 'coverage.complete'],
  ] as const)('rejects incomplete capture summaries', async (summary, field) => {
    await writeFile(join(after, 'summary.json'), JSON.stringify(summary));
    await expectRefusal(field);
  });

  test('rejects differing field sets and names fields unique to each side', async () => {
    const beforeEntry = { ...entry(), geometry: 'geometry/home.json' };
    await writeManifest(before, [beforeEntry]);
    await writeManifest(after, [{ ...entry('screens/different.png'), world: 'demo' }]);
    const diagnostic = await expectRefusal('manifest field');
    expect(diagnostic).toContain('geometry');
    expect(diagnostic).toContain('world');
  });

  test.each(['', '\n  \n', '{', 'null', '{}'])(
    'rejects an empty or malformed manifest (%j)',
    async (contents) => {
      await writeFile(join(after, 'manifest.jsonl'), contents);
      await expectRefusal('manifest.jsonl');
    },
  );
});
