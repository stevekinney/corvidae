#!/usr/bin/env bun

import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { parseArgs } from 'node:util';

import { PNG } from 'pngjs';
import { z } from 'zod';

import { cropImages, diffCaptures } from '../../chef/design-capture-diff.ts';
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
    screenKeys,
    path: (screen: string) => join(capture, screen),
    readImage: async (screen: string) => PNG.sync.read(await readFile(join(capture, screen))),
  };
}

const component = (screen: string) => componentSlug.parse(screen.split('/')[0]);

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
        'require-identical': { type: 'boolean' },
      },
    });
    const { before, after, out, selection } = values;
    if (!before || !after || !out) throw new Error('--before, --after and --out are required');
    const beforeSha = commit.parse(values['before-sha']);
    const afterSha = commit.parse(values['after-sha']);
    const [left, right] = await Promise.all([openRun(before, beforeSha), openRun(after, afterSha)]);
    if (left.record.shards !== right.record.shards) throw new Error('Fixture shard counts differ');

    let scope;
    if (selection !== undefined) {
      const selected = focusedSelection.parse(JSON.parse(await readFile(selection, 'utf8')));
      const expected = selected.fixtureComponentSlugs.join(',');
      const receipts = [left, right].map((run) => scopedFixtureRun.parse(JSON.parse(run.bytes)));
      for (const [index, run] of [left, right].entries()) {
        const captured = [...new Set(run.screenKeys.map(component))].toSorted().join(',');
        const receipt = receipts[index];
        if (
          !receipt ||
          captured !== expected ||
          !matchesFixtureRender(receipt, run.record.sha, expected, run.screenKeys.length)
        )
          throw new Error(`Fixture render ${run.record.sha} does not match the selection`);
      }
      scope = focusedFixtureScope.parse({
        ...selected,
        renders: { before: receipts[0], after: receipts[1] },
      });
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
    await writeFile(join(out, 'diff-report.json'), `${JSON.stringify(report, null, 2)}\n`);
    if (values['require-identical'] && changed.length > 0) {
      error(
        `Expected identical fixture renders. Differing images:\n${changed.map((screen) => screen.viewport).join('\n')}\n`,
      );
      return 1;
    }
    return 0;
  } catch (failure) {
    error(`visual diff: ${failure instanceof Error ? failure.message : String(failure)}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await runVisualDiff(Bun.argv.slice(2));
