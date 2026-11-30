#!/usr/bin/env bun

import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';

import { PNG } from 'pngjs';
import { z } from 'zod';

import { cropImages, diffCaptures } from '../../chef/design-capture-diff.ts';
import { EXPECTED_CAPTURE_IMAGES } from './docker-baseline-runner.ts';
import { FIXTURE_RASTERIZATION_FLAG } from './historical-capture.ts';

export const componentSlug = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .refine((slug) => slug !== 'all');
const commit = z.string().regex(/^[0-9a-f]{40}$/);

const runRecord = z.object({
  sha: commit,
  exitCode: z.literal(0),
  shards: z.number().int().positive(),
});
const scopedFixtureRun = runRecord.extend({
  chromiumRasterizationFlag: z.literal(FIXTURE_RASTERIZATION_FLAG),
  requestedScope: z.string(),
  componentScope: z.string(),
  imageCount: z.number().int().positive(),
});

const focusedSelection = z.object({
  changedInterfacePaths: z.array(z.string()),
  selectedSpecifications: z.tuple([]),
  fixtureComponentSlugs: z.array(componentSlug).min(1),
});
export const focusedFixtureScope = focusedSelection.extend({
  renders: z.object({ before: scopedFixtureRun, after: scopedFixtureRun }),
});

const sha256 = z.string().regex(/^[0-9a-f]{64}$/);
export const fixtureDriftImage = z.object({
  arm: z.enum(['before', 'after']),
  viewport: z.string().min(1),
});
const affectedImage = fixtureDriftImage.extend({
  changedPixels: z.number().int().positive(),
  ratio: z.number().positive().max(1),
  boundingBox: z.object({
    x: z.number().int().nonnegative(),
    y: z.number().int().nonnegative(),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
  }),
  digests: z.object({ primary: sha256, repeat: sha256, diff: sha256 }),
});
export const fixtureRepeatEvidence = z.object({
  status: z.enum(['stable', 'review-required']),
  renders: focusedFixtureScope.shape.renders,
  affected: z.array(affectedImage),
});

/** Whether both render receipts prove the named scope and the expected number of images. */
export function matchesFixtureRender(
  receipt: z.infer<typeof scopedFixtureRun>,
  sha: string,
  selection: string,
  imageCount: number,
): boolean {
  return (
    receipt.sha === sha &&
    receipt.requestedScope === selection &&
    receipt.componentScope === selection &&
    receipt.imageCount === imageCount
  );
}

async function openRun(directory: string, sha: string) {
  const path = join(directory, 'run.json');
  const bytes = await readFile(path, 'utf8');
  const record = runRecord.parse(JSON.parse(bytes));
  if (record.sha !== sha) throw new Error(`${path} records ${record.sha}, expected ${sha}`);
  const capture = join(directory, 'capture');
  const entries = await readdir(capture, { recursive: true, withFileTypes: true });
  const screenKeys = entries
    .filter((entry) => entry.isFile() && entry.name.endsWith('.png'))
    .map((entry) => relative(capture, join(entry.parentPath, entry.name)))
    .toSorted();
  if (screenKeys.length === 0) throw new Error(`No captured images in ${capture}`);
  return {
    record,
    bytes,
    directory,
    screenKeys,
    path: (screen: string) => join(capture, screen),
    readImage: async (screen: string) => PNG.sync.read(await readFile(join(capture, screen))),
  };
}

const component = (screen: string) => componentSlug.parse(screen.split('/')[0]);

async function checkScopedRun(run: Awaited<ReturnType<typeof openRun>>, selection: string) {
  const receipt = scopedFixtureRun.parse(JSON.parse(run.bytes));
  const captured = [...new Set(run.screenKeys.map(component))].toSorted().join(',');
  const manifest = await readFile(join(run.directory, EXPECTED_CAPTURE_IMAGES), 'utf8');
  const slugs = new Set(selection.split(','));
  const expected = [...new Set(manifest.trimEnd().split('\n'))]
    .filter((screen) => slugs.has(screen.split('/')[0] ?? ''))
    .toSorted();
  if (
    captured !== selection ||
    !matchesFixtureRender(receipt, run.record.sha, selection, run.screenKeys.length) ||
    expected.length !== run.screenKeys.length ||
    expected.some((screen, index) => screen !== run.screenKeys[index])
  )
    throw new Error(
      `Fixture render ${run.directory} is incomplete or does not match the selection`,
    );
  return receipt;
}

async function compareRepeat(
  arm: z.infer<typeof fixtureDriftImage>['arm'],
  primary: Awaited<ReturnType<typeof openRun>>,
  directory: string,
  selection: string,
) {
  const repeat = await openRun(directory, primary.record.sha);
  const receipt = await checkScopedRun(repeat, selection);
  if (primary.record.shards !== receipt.shards)
    throw new Error(`Fixture shard counts differ in the ${arm} repeat`);
  const { counts, screens } = await diffCaptures(primary, repeat);
  if (counts.added || counts.removed || counts.resized) {
    throw new Error(`Fixture image inventories or dimensions differ in the ${arm} repeat`);
  }
  return {
    receipt,
    async writeDrift(out: string) {
      const affected: z.infer<typeof affectedImage>[] = [];
      for (const screen of screens) {
        if (screen.status !== 'changed') continue;
        const { viewport, changedPixels, ratio, boundingBox } = screen;
        const [primaryBytes, repeatBytes] = await Promise.all([
          readFile(primary.path(viewport)),
          readFile(repeat.path(viewport)),
        ]);
        const first = PNG.sync.read(primaryBytes);
        const second = PNG.sync.read(repeatBytes);
        const [, , diff] = cropImages(first, second, {
          x: 0,
          y: 0,
          width: first.width,
          height: first.height,
        });
        const images = {
          primary: primaryBytes,
          repeat: repeatBytes,
          diff: PNG.sync.write(diff),
        };
        const destination = join(out, 'drift', arm, viewport);
        await mkdir(destination, { recursive: true });
        for (const [name, bytes] of Object.entries(images))
          await writeFile(join(destination, `${name}.png`), bytes);
        const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
        affected.push({
          arm,
          viewport,
          changedPixels,
          ratio,
          boundingBox,
          digests: {
            primary: digest(images.primary),
            repeat: digest(images.repeat),
            diff: digest(images.diff),
          },
        });
      }
      return affected;
    },
  };
}

/** Compares merged fixture runs and writes exact image counts and changed-only evidence. */
export async function runVisualDiff(
  args: string[],
  error: (message: string) => void = (message) => process.stderr.write(message),
): Promise<number> {
  try {
    const { values } = parseArgs({
      args,
      options: {
        before: { type: 'string' },
        after: { type: 'string' },
        'before-sha': { type: 'string' },
        'after-sha': { type: 'string' },
        out: { type: 'string' },
        selection: { type: 'string' },
        'before-repeat': { type: 'string' },
        'after-repeat': { type: 'string' },
        'require-identical': { type: 'boolean' },
      },
    });
    const { before, after, out, selection } = values;
    if (!before || !after || !out) throw new Error('--before, --after and --out are required');
    const beforeSha = commit.parse(values['before-sha']);
    const afterSha = commit.parse(values['after-sha']);
    const [left, right] = await Promise.all([openRun(before, beforeSha), openRun(after, afterSha)]);
    if (left.record.shards !== right.record.shards) throw new Error('Fixture shard counts differ');

    const beforeRepeat = values['before-repeat'];
    const afterRepeat = values['after-repeat'];
    let scope;
    let repeats;
    if (selection !== undefined) {
      if (!beforeRepeat || !afterRepeat)
        throw new Error('Focused comparisons require --before-repeat and --after-repeat');
      const directories = await Promise.all(
        [before, after, beforeRepeat, afterRepeat].map((path) => realpath(path)),
      );
      if (new Set(directories).size !== directories.length)
        throw new Error('Focused comparisons require four separate render directories');
      const selected = focusedSelection.parse(JSON.parse(await readFile(selection, 'utf8')));
      const expected = selected.fixtureComponentSlugs.join(',');
      const [beforeReceipt, afterReceipt] = await Promise.all([
        checkScopedRun(left, expected),
        checkScopedRun(right, expected),
      ]);
      scope = { ...selected, renders: { before: beforeReceipt, after: afterReceipt } };
      repeats = await Promise.all([
        compareRepeat('before', left, beforeRepeat, expected),
        compareRepeat('after', right, afterRepeat, expected),
      ]);
    } else if (beforeRepeat !== undefined || afterRepeat !== undefined) {
      throw new Error('Repeat comparisons require --selection');
    }

    const { counts, screens } = await diffCaptures(left, right);
    const report = {
      beforeSha,
      afterSha,
      counts,
      screens: screens.map((screen) => ({ ...screen, component: component(screen.viewport) })),
      scope,
    };
    const changed = report.screens.filter((screen) => screen.status !== 'unchanged');
    // Refuse to reuse a directory with old crops or reports.
    await mkdir(out, { recursive: true });
    const existing = await readdir(out);
    if (existing.length > 0) throw new Error(`${out} must be empty`);

    for (const screen of changed) {
      const { viewport, status } = screen;
      const directory = join(out, 'changed', viewport);
      await mkdir(directory, { recursive: true });
      if (status === 'changed') {
        const crops = cropImages(
          await left.readImage(viewport),
          await right.readImage(viewport),
          screen.boundingBox,
        );
        for (const [index, crop] of crops.entries()) {
          const name = ['before.png', 'after.png', 'diff.png'][index]!;
          await writeFile(join(directory, name), PNG.sync.write(crop));
        }
      } else {
        if (status !== 'added') await copyFile(left.path(viewport), join(directory, 'before.png'));
        if (status !== 'removed')
          await copyFile(right.path(viewport), join(directory, 'after.png'));
      }
    }
    let repeatEvidence;
    if (repeats) {
      const [beforePass, afterPass] = repeats;
      const affected = [
        ...(await beforePass.writeDrift(out)),
        ...(await afterPass.writeDrift(out)),
      ];
      repeatEvidence = {
        status: affected.length > 0 ? 'review-required' : 'stable',
        renders: { before: beforePass.receipt, after: afterPass.receipt },
        affected,
      };
    }
    await writeFile(
      join(out, 'diff-report.json'),
      `${JSON.stringify({ ...report, repeatEvidence }, null, 2)}\n`,
    );
    if (values['require-identical']) {
      const differences = [
        ...changed.map(({ viewport }) => viewport),
        ...(repeatEvidence?.affected.map(({ arm, viewport }) => `${arm} repeat: ${viewport}`) ??
          []),
      ];
      if (differences.length > 0) {
        error(`Expected identical fixture renders. Differing images:\n${differences.join('\n')}\n`);
        return 1;
      }
    }
    return 0;
  } catch (failure) {
    error(`visual diff: ${failure instanceof Error ? failure.message : String(failure)}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await runVisualDiff(Bun.argv.slice(2));
