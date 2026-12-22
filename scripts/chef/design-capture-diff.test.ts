import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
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

  async function crop(options: { beforeSha?: string; afterSha?: string; out?: string } = {}) {
    let stderr = '';
    const code = await runDesignCaptureDiff(
      [
        'crop',
        '--report',
        reportPath,
        '--before',
        before,
        '--after',
        after,
        '--before-sha',
        options.beforeSha ?? beforeSha,
        '--after-sha',
        options.afterSha ?? afterSha,
        '--out',
        options.out ?? dirname(reportPath),
      ],
      (message) => {
        stderr += message;
      },
    );
    return { code, stderr };
  }

  async function reviewInput(): Promise<unknown> {
    return JSON.parse(await readFile(join(dirname(reportPath), 'review-input.json'), 'utf8'));
  }

  async function outputImage(relativePath: string): Promise<PNG> {
    return PNG.sync.read(await readFile(join(dirname(reportPath), relativePath)));
  }

  test('crops only changed screens and shows exact RGBA differences inside the padding', async () => {
    const changed = 'screens/nested/Home.png';
    const entries = [viewport, changed, 'screens/account.png', 'screens/agents.png'].map(entry);
    const original = image(210, 200);
    const modified = image(210, 200);
    modified.data[(90 * 210 + 12) * 4 + 3] = 0;
    modified.data[(92 * 210 + 18) * 4] = 0;
    for (const [directory, png] of [
      [before, original],
      [after, modified],
    ] as const) {
      await writeManifest(directory, entries);
      for (const screen of entries) {
        await writeImage(directory, screen.viewport, screen.viewport === changed ? png : image());
      }
    }
    expect(await run()).toEqual({ code: 0, stderr: '' });
    const originalReport = await readFile(reportPath);
    expect(await crop()).toEqual({ code: 0, stderr: '' });
    expect(await readFile(reportPath)).toEqual(originalReport);
    const outputFiles = await readdir(dirname(reportPath));
    expect(outputFiles.toSorted()).toEqual(['changed', 'diff-report.json', 'review-input.json']);
    expect(await readdir(join(dirname(reportPath), 'changed'))).toEqual(['Home']);

    const paths = {
      before: 'changed/Home/before.png',
      after: 'changed/Home/after.png',
      diff: 'changed/Home/diff.png',
    };
    for (const path of Object.values(paths)) {
      const { width, height } = await outputImage(path);
      expect([width, height]).toEqual([83, 131]);
    }
    const difference = await outputImage(paths.diff);
    expect(difference.data[(64 * 83 + 12) * 4 + 3]).toBe(255);
    expect(difference.data[(66 * 83 + 18) * 4 + 3]).toBe(255);
    expect(difference.data[(64 * 83 + 11) * 4 + 3]).toBe(0);
    expect(await reviewInput()).toEqual({
      beforeSha,
      afterSha,
      comparisonIntent: 'review',
      autoPass: false,
      screens: [
        {
          viewport: changed,
          status: 'changed',
          ...paths,
          boundingBox: { x: 12, y: 90, width: 7, height: 3 },
        },
      ],
    });
  });

  test('writes whole images and nullable paths for added, removed and resized screens', async () => {
    const added = 'screens/Added.png';
    const removed = 'screens/Removed.png';
    await writeManifest(before, [entry(removed), entry()]);
    await writeManifest(after, [entry(added), entry()]);
    await writeImage(before, removed, image(31, 21));
    await writeImage(after, added, image(24, 19));
    await writeImage(after, viewport, image(23, 17));

    expect(await run()).toEqual({ code: 0, stderr: '' });
    expect(await crop()).toEqual({ code: 0, stderr: '' });
    expect(await reviewInput()).toEqual({
      beforeSha,
      afterSha,
      comparisonIntent: 'review',
      autoPass: false,
      screens: [
        {
          viewport: added,
          status: 'added',
          before: null,
          after: 'changed/Added/after.png',
          diff: null,
          boundingBox: null,
        },
        {
          viewport,
          status: 'resized',
          before: 'changed/home/before.png',
          after: 'changed/home/after.png',
          diff: null,
          boundingBox: null,
        },
        {
          viewport: removed,
          status: 'removed',
          before: 'changed/Removed/before.png',
          after: null,
          diff: null,
          boundingBox: null,
        },
      ],
    });
    for (const [path, width, height] of [
      ['changed/Added/after.png', 24, 19],
      ['changed/Removed/before.png', 31, 21],
      ['changed/home/before.png', 100, 100],
      ['changed/home/after.png', 23, 17],
    ] as const) {
      const png = await outputImage(path);
      expect([png.width, png.height]).toEqual([width, height]);
    }
    for (const [slug, files] of [
      ['Added', ['after.png']],
      ['Removed', ['before.png']],
      ['home', ['after.png', 'before.png']],
    ] as const) {
      const imageFiles = await readdir(join(dirname(reportPath), 'changed', slug));
      expect(imageFiles.toSorted()).toEqual([...files]);
    }
  });

  test('orders screens by manifest width and theme instead of PNG name or dimensions', async () => {
    const widths = [1920, 1280, 768, 375, 320];
    const entries = widths.flatMap((width) =>
      (['light', 'dark'] as const).map((colorScheme) => ({
        ...entry(`screens/${width}-${colorScheme}.png`),
        width,
        colorScheme,
      })),
    );
    await writeManifest(after, [entry(), ...entries.toReversed()]);
    for (const screen of entries) await writeImage(after, screen.viewport, image(2, 2));

    expect(await run()).toEqual({ code: 0, stderr: '' });
    expect(await crop()).toEqual({ code: 0, stderr: '' });
    expect(await reviewInput()).toMatchObject({
      screens: entries.map(({ viewport }) => ({ viewport })),
    });
  });

  test('auto-passes an unchanged report without writing any images', async () => {
    expect(await run()).toEqual({ code: 0, stderr: '' });
    expect(await crop()).toEqual({ code: 0, stderr: '' });
    expect(await reviewInput()).toEqual({
      beforeSha,
      afterSha,
      comparisonIntent: 'review',
      screens: [],
      autoPass: true,
    });
    const outputFiles = await readdir(dirname(reportPath));
    expect(outputFiles.toSorted()).toEqual(['diff-report.json', 'review-input.json']);
  });

  test.each([{ beforeSha: afterSha }, { afterSha: beforeSha }])(
    'refuses mismatched SHAs without creating output (%j)',
    async (options) => {
      expect(await run()).toEqual({ code: 0, stderr: '' });
      const out = join(root, 'new-output');
      expect(await crop({ ...options, out })).toMatchObject({
        code: 1,
        stderr: expect.stringContaining('SHA'),
      });
      expect(await readdir(root)).not.toContain('new-output');
    },
  );

  test('refuses a missing image named by the report even when the screen is unchanged', async () => {
    expect(await run()).toEqual({ code: 0, stderr: '' });
    await rm(join(after, viewport));
    expect(await crop()).toMatchObject({ code: 1, stderr: expect.stringContaining(viewport) });
    expect(await readdir(dirname(reportPath))).toEqual(['diff-report.json']);
  });

  test('refuses colliding PNG basenames before writing output', async () => {
    const entries = ['screens/one/Same.png', 'screens/two/Same.png'].map(entry);
    await writeManifest(after, [entry(), ...entries]);
    for (const screen of entries) await writeImage(after, screen.viewport, image(2, 2));

    expect(await run()).toEqual({ code: 0, stderr: '' });
    expect(await crop()).toMatchObject({ code: 1, stderr: expect.stringContaining('Same') });
    expect(await readdir(dirname(reportPath))).toEqual(['diff-report.json']);
  });

  test.each(['changed/previous.png', 'review-input.json'])(
    'preserves prior output at %s when crop refuses',
    async (relativePath) => {
      expect(await run()).toEqual({ code: 0, stderr: '' });
      const path = join(dirname(reportPath), relativePath);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, 'previous');
      const originalFiles = await readdir(dirname(reportPath));

      expect(await crop()).toMatchObject({
        code: 1,
        stderr: expect.stringContaining('already exists'),
      });
      expect(await readFile(path, 'utf8')).toBe('previous');
      const outputFiles = await readdir(dirname(reportPath));
      expect(outputFiles.toSorted()).toEqual(originalFiles.toSorted());
    },
  );

  test('reports a palette shift that the baseline threshold ignores', async () => {
    const grey = image(100, 100, [244, 246, 249, 255]);
    const white = image();
    expect(pixelmatch(grey.data, white.data, undefined, 100, 100, { threshold: 0.1 })).toBe(0);
    await writeImage(before, viewport, grey);

    expect(await run()).toEqual({ code: 0, stderr: '' });
    expect(await report()).toEqual({
      beforeSha,
      afterSha,
      comparisonIntent: 'review',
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
        comparisonIntent: identical ? 'identical' : 'review',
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
      comparisonIntent: 'review',
      counts: { unchanged: 0, changed: 0, added: 1, removed: 1, resized: 1 },
      screens: [
        { viewport: added, status: 'added' },
        { viewport: removed, status: 'removed' },
        { viewport, status: 'resized' },
      ],
    });
  });

  test('expect-change accepts only changed screens, reports its intent, and never combines with a strict control', async () => {
    const baseArguments = [
      '--before',
      before,
      '--after',
      after,
      '--before-sha',
      beforeSha,
      '--after-sha',
      afterSha,
      '--out',
      dirname(reportPath),
    ];
    const attempt = async (...flags: string[]) => {
      let stderr = '';
      const code = await runDesignCaptureDiff([...baseArguments, ...flags], (message) => {
        stderr += message;
      });
      return { code, stderr };
    };
    // The fixture's screens are identical, so a declared change is not shown.
    const notShown = await attempt('--expect-change');
    expect(notShown.code).toBe(1);
    expect(notShown.stderr).toContain('every screen is identical');
    expect(await report()).toMatchObject({ comparisonIntent: 'expected-fixture-change' });

    await writeImage(after, viewport, image(100, 100, [244, 246, 249, 255]));
    expect(await attempt('--expect-change')).toEqual({ code: 0, stderr: '' });
    expect(await report()).toMatchObject({
      comparisonIntent: 'expected-fixture-change',
      counts: { changed: 1 },
    });

    // A missing screen is not the expected change, and the strict control keeps failing on any pixel.
    await writeManifest(after, [entry(), entry('screens/extra.png')]);
    await writeImage(after, 'screens/extra.png', image());
    const withExtra = await attempt('--expect-change');
    expect(withExtra.code).toBe(1);
    expect(withExtra.stderr).toContain('screens/extra.png (added)');
    const strict = await attempt('--require-identical');
    expect(strict.code).toBe(1);

    const both = await attempt('--expect-change', '--require-identical');
    expect(both).toMatchObject({ code: 1 });
    expect(both.stderr).toContain('cannot be combined');
    let cropStderr = '';
    const cropCode = await runDesignCaptureDiff(
      [
        'crop',
        '--report',
        reportPath,
        '--before',
        before,
        '--after',
        after,
        '--before-sha',
        beforeSha,
        '--after-sha',
        afterSha,
        '--out',
        dirname(reportPath),
        '--expect-change',
      ],
      (message) => {
        cropStderr += message;
      },
    );
    expect(cropCode).toBe(1);
    expect(cropStderr).toContain('--expect-change applies to comparison');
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

  // A capture records `full` only for a page taller than its window, so a change that stops the
  // last such page scrolling, or starts the first one, leaves the field on one side.
  test.each(['before', 'after'] as const)(
    'compares captures when only the %s side has a page tall enough for a full PNG',
    async (side) => {
      const full = 'screens/home.full.png';
      const directory = side === 'before' ? before : after;
      await writeManifest(directory, [{ ...entry(), full }]);
      await expectRefusal(join(directory, full));
      await writeImage(directory, full, image());
      expect(await run({ identical: true })).toEqual({ code: 0, stderr: '' });
      expect(await report()).toMatchObject({
        counts: { unchanged: 1, changed: 0, added: 0, removed: 0, resized: 0 },
        screens: [{ viewport, status: 'unchanged' }],
      });
    },
  );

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
