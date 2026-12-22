#!/usr/bin/env bun

import { copyFile, lstat, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { parseArgs } from 'node:util';

import { PNG } from 'pngjs';

import {
  reviewOrder,
  type ReviewOrderEntry,
} from '../../applications/interborough/scripts/design-review-rows.ts';

type CaptureImage = {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
};

type Capture = {
  readonly screenKeys: readonly string[];
  readonly readImage: (screenKey: string) => CaptureImage | Promise<CaptureImage>;
};

type ScreenStatus = 'unchanged' | 'changed' | 'added' | 'removed' | 'resized';

type BoundingBox = { x: number; y: number; width: number; height: number };

type ScreenDifference =
  | { viewport: string; status: Exclude<ScreenStatus, 'changed'> }
  | {
      viewport: string;
      status: 'changed';
      changedPixels: number;
      ratio: number;
      boundingBox: BoundingBox;
    };

type CaptureDifference = {
  counts: Record<ScreenStatus, number>;
  screens: ScreenDifference[];
};

type DirectoryCapture = Capture & {
  manifestFields: ReadonlySet<string>;
  manifest: ReadonlyMap<string, Record<string, unknown>>;
};

async function readCaptureImage(capture: Capture, viewport: string): Promise<CaptureImage> {
  const image = await capture.readImage(viewport);
  const { width, height, data } = image;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0 ||
    data.length !== width * height * 4
  ) {
    throw new Error(`Invalid RGBA image dimensions or data for ${viewport}`);
  }
  return image;
}

function rgbaWords(data: Uint8Array): Uint32Array {
  const aligned = data.byteOffset % 4 === 0 ? data : Uint8Array.from(data);
  return new Uint32Array(aligned.buffer, aligned.byteOffset, aligned.byteLength / 4);
}

function compareImages(
  viewport: string,
  before: CaptureImage,
  after: CaptureImage,
): ScreenDifference {
  const { width, height } = after;
  if (before.width !== width || before.height !== height) return { viewport, status: 'resized' };

  const beforePixels = rgbaWords(before.data);
  const afterPixels = rgbaWords(after.data);
  let changedPixels = 0;
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let index = 0; index < afterPixels.length; index += 1) {
    if (beforePixels[index] === afterPixels[index]) continue;
    changedPixels += 1;
    const x = index % width;
    const y = Math.floor(index / width);
    left = Math.min(left, x);
    top = Math.min(top, y);
    right = Math.max(right, x);
    bottom = Math.max(bottom, y);
  }
  if (changedPixels === 0) return { viewport, status: 'unchanged' };
  return {
    viewport,
    status: 'changed',
    changedPixels,
    ratio: changedPixels / afterPixels.length,
    boundingBox: { x: left, y: top, width: right - left + 1, height: bottom - top + 1 },
  };
}

/** Compares captures by case-sensitive screen key using their decoded RGBA image readers. */
export async function diffCaptures(before: Capture, after: Capture): Promise<CaptureDifference> {
  const beforeKeys = new Set(before.screenKeys);
  const afterKeys = new Set(after.screenKeys);
  const keys = [...new Set([...beforeKeys, ...afterKeys])].toSorted();
  const counts: CaptureDifference['counts'] = {
    unchanged: 0,
    changed: 0,
    added: 0,
    removed: 0,
    resized: 0,
  };
  const screens: ScreenDifference[] = [];

  for (const viewport of keys) {
    const beforeImage = beforeKeys.has(viewport)
      ? await readCaptureImage(before, viewport)
      : undefined;
    const afterImage = afterKeys.has(viewport)
      ? await readCaptureImage(after, viewport)
      : undefined;
    let screen: ScreenDifference;
    if (beforeImage === undefined) screen = { viewport, status: 'added' };
    else if (afterImage === undefined) screen = { viewport, status: 'removed' };
    else screen = compareImages(viewport, beforeImage, afterImage);
    counts[screen.status] += 1;
    screens.push(screen);
  }
  return { counts, screens };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseJson(text: string, location: string): unknown {
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`Invalid JSON in ${location}: ${describeFailure(error)}`, { cause: error });
  }
}

function describeFailure(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function checkSummary(directory: string): Promise<void> {
  const path = join(directory, 'summary.json');
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (isRecord(error) && error['code'] === 'ENOENT') return;
    throw error;
  }
  const summary = parseJson(text, path);
  if (!isRecord(summary)) throw new Error(`Expected a JSON object in ${path}`);
  const { clean, coverage } = summary;
  if (clean === false) throw new Error(`${path} records clean: false`);
  if (isRecord(coverage) && coverage['complete'] === false) {
    throw new Error(`${path} records coverage.complete: false`);
  }
}

function isScreenPath(path: unknown): path is string {
  return (
    typeof path === 'string' &&
    path.startsWith('screens/') &&
    path.endsWith('.png') &&
    !path.includes('\\') &&
    path.split('/').every((segment) => segment !== '' && segment !== '.' && segment !== '..')
  );
}

async function openCapture(directory: string): Promise<DirectoryCapture> {
  await checkSummary(directory);
  const manifest = join(directory, 'manifest.jsonl');
  const text = await readFile(manifest, 'utf8');
  const lines = text.split('\n');
  const manifestFields = new Set<string>();
  const screens = new Map<string, Record<string, unknown>>();
  for (const [index, line] of lines.entries()) {
    if (line.trim() === '') continue;
    const location = `${manifest}:${index + 1}`;
    const entry = parseJson(line, location);
    if (!isRecord(entry)) throw new Error(`Expected a JSON object in ${location}`);
    const { viewport, full } = entry;
    if (!isScreenPath(viewport)) {
      throw new Error(`Expected a viewport PNG path under screens/ in ${location}`);
    }
    if (full !== undefined && !isScreenPath(full)) {
      throw new Error(`Expected a full PNG path under screens/ in ${location}`);
    }
    if (screens.has(viewport)) {
      throw new Error(`Duplicate viewport ${viewport} in ${location}`);
    }
    screens.set(viewport, entry);
    // `full` says the page was taller than its window, which a change under review may alter. It is a
    // fact about the page, not about the capture's format, so it takes no part in the field check.
    for (const field of Object.keys(entry)) if (field !== 'full') manifestFields.add(field);
  }
  if (screens.size === 0) throw new Error(`No screens in ${manifest}`);
  return {
    screenKeys: [...screens.keys()],
    manifestFields,
    manifest: screens,
    async readImage(viewport) {
      const path = join(directory, viewport);
      const full = screens.get(viewport)?.['full'];
      if (typeof full === 'string') {
        const fullPath = join(directory, full);
        const fullFile = await stat(fullPath);
        if (!fullFile.isFile()) throw new Error(`Expected a PNG file at ${fullPath}`);
      }
      try {
        return PNG.sync.read(await readFile(path));
      } catch (error) {
        throw new Error(`Cannot read PNG ${path}: ${describeFailure(error)}`, { cause: error });
      }
    },
  };
}

function checkManifestFields(before: DirectoryCapture, after: DirectoryCapture): void {
  const beforeOnly = [...before.manifestFields].filter((field) => !after.manifestFields.has(field));
  const afterOnly = [...after.manifestFields].filter((field) => !before.manifestFields.has(field));
  if (beforeOnly.length > 0 || afterOnly.length > 0) {
    throw new Error(
      `Different manifest field names. Before only: ${beforeOnly.toSorted().join(', ') || '(none)'}. After only: ${afterOnly.toSorted().join(', ') || '(none)'}.`,
    );
  }
}

function requireSha(value: string | undefined, option: string): string {
  if (value?.length !== 40 || /[^0-9a-f]/.test(value)) {
    throw new Error(`--${option} must be 40 lowercase hexadecimal characters`);
  }
  return value;
}

type ReportScreen = {
  viewport: string;
  status: ScreenStatus;
  boundingBox: BoundingBox | null;
};

type ReviewScreen = ReportScreen & {
  before: string | null;
  after: string | null;
  diff: string | null;
};

function isIntegerAtLeast(value: unknown, minimum: number): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum;
}

function readReportScreen(value: unknown): ReportScreen {
  if (!isRecord(value) || !isScreenPath(value['viewport'])) {
    throw new Error('Expected a report screen with a viewport PNG path under screens/');
  }
  const { viewport, status, boundingBox } = value;
  if (status === 'changed') {
    if (!isRecord(boundingBox)) throw new Error(`Missing bounding box for ${viewport}`);
    const { x, y, width, height } = boundingBox;
    if (
      !isIntegerAtLeast(x, 0) ||
      !isIntegerAtLeast(y, 0) ||
      !isIntegerAtLeast(width, 1) ||
      !isIntegerAtLeast(height, 1)
    )
      throw new Error(`Invalid bounding box for ${viewport}`);
    return { viewport, status, boundingBox: { x, y, width, height } };
  }
  if (
    status === 'unchanged' ||
    status === 'added' ||
    status === 'removed' ||
    status === 'resized'
  ) {
    return { viewport, status, boundingBox: null };
  }
  throw new Error(`Invalid report status for ${viewport}`);
}

async function requireUnusedPath(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if (isRecord(error) && error['code'] === 'ENOENT') return;
    throw error;
  }
  throw new Error(`${path} already exists`);
}

/** Crops a changed region with context and highlights each differing pixel. */
export function cropImages(before: PNG, after: PNG, box: BoundingBox): [PNG, PNG, PNG] {
  if (
    before.width !== after.width ||
    before.height !== after.height ||
    box.x + box.width > after.width ||
    box.y + box.height > after.height
  )
    throw new Error('Changed capture dimensions do not match its bounding box');

  const padding = 64;
  const x = Math.max(0, box.x - padding);
  const y = Math.max(0, box.y - padding);
  const width = Math.min(after.width, box.x + box.width + padding) - x;
  const height = Math.min(after.height, box.y + box.height + padding) - y;
  const beforeCrop = new PNG({ width, height });
  const afterCrop = new PNG({ width, height });
  const diff = new PNG({ width, height, fill: true });
  PNG.bitblt(before, beforeCrop, x, y, width, height, 0, 0);
  PNG.bitblt(after, afterCrop, x, y, width, height, 0, 0);

  const beforePixels = rgbaWords(beforeCrop.data);
  const afterPixels = rgbaWords(afterCrop.data);
  for (let index = 0; index < afterPixels.length; index += 1) {
    if (beforePixels[index] === afterPixels[index]) continue;
    diff.data[index * 4] = 255;
    diff.data[index * 4 + 3] = 255;
  }
  return [beforeCrop, afterCrop, diff];
}

/**
 * What a comparison expects of its screens. `identical` is a control that should draw the same
 * pixels, so any difference fails. `expected-fixture-change` declares an intended change to the
 * data a showcase shows: only changed screens are accepted, and they go to independent review.
 * `review` is an interface change a reviewer judges, with nothing asserted about it.
 */
const comparisonIntents = ['identical', 'expected-fixture-change', 'review'] as const;
type ComparisonIntent = (typeof comparisonIntents)[number];

async function writeReviewInput(
  reportPath: string,
  beforeDirectory: string,
  afterDirectory: string,
  outputDirectory: string,
  beforeSha: string,
  afterSha: string,
): Promise<void> {
  const report = parseJson(await readFile(reportPath, 'utf8'), reportPath);
  if (!isRecord(report) || !Array.isArray(report['screens'])) {
    throw new Error(`Expected a capture diff report in ${reportPath}`);
  }
  if (report['beforeSha'] !== beforeSha || report['afterSha'] !== afterSha) {
    throw new Error('Capture SHA does not match the diff report');
  }
  const changedDirectory = join(outputDirectory, 'changed');
  const reviewPath = join(outputDirectory, 'review-input.json');
  await requireUnusedPath(changedDirectory);
  await requireUnusedPath(reviewPath);
  const [before, after] = await Promise.all([
    openCapture(beforeDirectory),
    openCapture(afterDirectory),
  ]);
  const plans = new Map<string, ReviewOrderEntry & { slug: string; screen: ReviewScreen }>();
  const slugs = new Set<string>();

  for (const value of report['screens']) {
    const screen = readReportScreen(value);
    const { viewport, status } = screen;
    for (const [capture, directory, required] of [
      [before, beforeDirectory, status !== 'added'],
      [after, afterDirectory, status !== 'removed'],
    ] as const) {
      if (!required) continue;
      const path = join(directory, viewport);
      const file = await stat(path);
      if (!capture.manifest.has(viewport) || !file.isFile()) {
        throw new Error(`Missing capture image ${path}`);
      }
    }
    if (status === 'unchanged') continue;
    const slug = basename(viewport, '.png');
    if (slug === '' || slug === '.' || slug === '..' || slugs.has(slug)) {
      throw new Error(`Invalid or colliding output slug "${slug}" for ${viewport}`);
    }
    slugs.add(slug);
    const metadata =
      status === 'removed' ? before.manifest.get(viewport) : after.manifest.get(viewport);
    const { width, colorScheme } = metadata ?? {};
    if (!isIntegerAtLeast(width, 1) || (colorScheme !== 'light' && colorScheme !== 'dark')) {
      throw new Error(`Invalid manifest width or colorScheme for ${viewport}`);
    }
    plans.set(viewport, {
      width,
      colorScheme,
      slug,
      screen: {
        ...screen,
        before: status === 'added' ? null : `changed/${slug}/before.png`,
        after: status === 'removed' ? null : `changed/${slug}/after.png`,
        diff: status === 'changed' ? `changed/${slug}/diff.png` : null,
      },
    });
  }

  const captureOrder = new Set([...after.screenKeys, ...before.screenKeys]);
  const ordered = reviewOrder([...captureOrder].flatMap((viewport) => plans.get(viewport) ?? []));
  const screens = ordered.map(({ screen }) => screen);
  await mkdir(outputDirectory, { recursive: true });
  if (screens.length > 0) await mkdir(changedDirectory);
  try {
    for (const { slug, screen } of ordered) {
      await mkdir(join(changedDirectory, slug));
      const { viewport, boundingBox } = screen;
      const beforePath = join(beforeDirectory, viewport);
      const afterPath = join(afterDirectory, viewport);
      if (boundingBox && screen.before && screen.after && screen.diff) {
        const [beforeCrop, afterCrop, diff] = cropImages(
          PNG.sync.read(await readFile(beforePath)),
          PNG.sync.read(await readFile(afterPath)),
          boundingBox,
        );
        await writeFile(join(outputDirectory, screen.before), PNG.sync.write(beforeCrop));
        await writeFile(join(outputDirectory, screen.after), PNG.sync.write(afterCrop));
        await writeFile(join(outputDirectory, screen.diff), PNG.sync.write(diff));
      } else {
        if (screen.before) await copyFile(beforePath, join(outputDirectory, screen.before));
        if (screen.after) await copyFile(afterPath, join(outputDirectory, screen.after));
      }
    }
    // The comparison's own intent travels with the screens a reviewer judges.
    const comparisonIntent = comparisonIntents.find(
      (intent) => intent === report['comparisonIntent'],
    );
    const input = {
      beforeSha,
      afterSha,
      ...(comparisonIntent === undefined ? {} : { comparisonIntent }),
      screens,
      autoPass: screens.length === 0,
    };
    await writeFile(reviewPath, `${JSON.stringify(input, null, 2)}\n`, { flag: 'wx' });
  } catch (error) {
    if (screens.length > 0) await rm(changedDirectory, { recursive: true, force: true });
    throw error;
  }
}

/** Runs the capture comparison or crop command and returns its process exit code. */
export async function runDesignCaptureDiff(
  arguments_: readonly string[],
  standardError: (message: string) => void = (message) => process.stderr.write(message),
): Promise<number> {
  try {
    const crop = arguments_[0] === 'crop';
    const { values } = parseArgs({
      args: crop ? arguments_.slice(1) : [...arguments_],
      options: {
        before: { type: 'string' },
        after: { type: 'string' },
        'before-sha': { type: 'string' },
        'after-sha': { type: 'string' },
        out: { type: 'string' },
        report: { type: 'string' },
        'require-identical': { type: 'boolean' },
        'expect-change': { type: 'boolean' },
      },
    });
    if (crop && values['require-identical'])
      throw new Error('--require-identical applies to comparison');
    if (crop && values['expect-change']) throw new Error('--expect-change applies to comparison');
    if (values['require-identical'] && values['expect-change'])
      throw new Error('--require-identical and --expect-change cannot be combined');
    if (!crop && values.report !== undefined) throw new Error('--report requires the crop command');
    const outputDirectory = values.out;
    if (!outputDirectory) {
      throw new Error('--before, --after and --out must name directories');
    }
    if (crop) {
      if (!values.before || !values.after || !values.report) {
        throw new Error('crop requires --before, --after and --report');
      }
      await writeReviewInput(
        values.report,
        values.before,
        values.after,
        outputDirectory,
        requireSha(values['before-sha'], 'before-sha'),
        requireSha(values['after-sha'], 'after-sha'),
      );
      return 0;
    }
    const reportPath = join(outputDirectory, 'diff-report.json');
    await rm(reportPath, { force: true });

    const beforeSha = requireSha(values['before-sha'], 'before-sha');
    const afterSha = requireSha(values['after-sha'], 'after-sha');
    if (!values.before || !values.after) {
      throw new Error('--before, --after and --out must name directories');
    }
    const [before, after] = await Promise.all([
      openCapture(values.before),
      openCapture(values.after),
    ]);
    checkManifestFields(before, after);
    const difference = await diffCaptures(before, after);
    const comparisonIntent: ComparisonIntent =
      values['require-identical'] === true
        ? 'identical'
        : values['expect-change'] === true
          ? 'expected-fixture-change'
          : 'review';
    const report = { beforeSha, afterSha, comparisonIntent, ...difference };
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);

    if (comparisonIntent === 'expected-fixture-change') {
      // Only a changed screen can be the expected data change; a screen present in one revision
      // alone is a missing capture, and an unchanged run did not show the change at all.
      const unusable = report.screens.filter(
        (screen) => screen.status !== 'unchanged' && screen.status !== 'changed',
      );
      if (unusable.length > 0) {
        standardError(
          `an expected fixture change cannot account for added, removed or resized screens: missing or unusable capture\n${unusable.map((screen) => `${screen.viewport} (${screen.status})`).join('\n')}\n`,
        );
        return 1;
      }
      if (!report.screens.some((screen) => screen.status === 'changed')) {
        standardError(
          'an expected fixture change was declared, but every screen is identical: the change is not shown\n',
        );
        return 1;
      }
    }
    if (values['require-identical'] === true) {
      const differing = report.screens.filter((screen) => screen.status !== 'unchanged');
      if (differing.length > 0) {
        standardError(
          `captures differ though nothing that draws them changed: nondeterminism\n${differing.map((screen) => screen.viewport).join('\n')}\n`,
        );
        return 1;
      }
    }
    return 0;
  } catch (error) {
    standardError(`design capture diff: ${describeFailure(error)}\n`);
    return 1;
  }
}

if (import.meta.main) process.exitCode = await runDesignCaptureDiff(Bun.argv.slice(2));
