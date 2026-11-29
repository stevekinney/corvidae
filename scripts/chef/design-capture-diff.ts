#!/usr/bin/env bun

import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import pixelmatch from 'pixelmatch';
import { PNG } from 'pngjs';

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

type ScreenDifference =
  | { viewport: string; status: Exclude<ScreenStatus, 'changed'> }
  | {
      viewport: string;
      status: 'changed';
      changedPixels: number;
      ratio: number;
      boundingBox: { x: number; y: number; width: number; height: number };
    };

type CaptureDifference = {
  counts: Record<ScreenStatus, number>;
  screens: ScreenDifference[];
};

type DirectoryCapture = Capture & { manifestFields: ReadonlySet<string> };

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

function compareImages(
  viewport: string,
  before: CaptureImage,
  after: CaptureImage,
): ScreenDifference {
  const { width, height } = after;
  if (before.width !== width || before.height !== height) return { viewport, status: 'resized' };

  // Pixelmatch reads the RGBA bytes as 32-bit words. In-memory readers may return offset views.
  const beforeData = before.data.byteOffset % 4 === 0 ? before.data : Uint8Array.from(before.data);
  const afterData = after.data.byteOffset % 4 === 0 ? after.data : Uint8Array.from(after.data);
  const totalPixels = width * height;
  const mask = new Uint8Array(totalPixels * 4);
  let changedPixels = pixelmatch(beforeData, afterData, mask, width, height, {
    threshold: 0,
    includeAA: true,
    diffMask: true,
  });
  const beforePixels = new Uint32Array(beforeData.buffer, beforeData.byteOffset, totalPixels);
  const afterPixels = new Uint32Array(afterData.buffer, afterData.byteOffset, totalPixels);
  let left = width;
  let top = height;
  let right = -1;
  let bottom = -1;
  for (let index = 0; index < totalPixels; index += 1) {
    if (mask[index * 4 + 3] === 0) {
      // Pixelmatch composites transparency, so distinct RGBA pixels can have zero color distance.
      const alphaOffset = index * 4 + 3;
      if (
        (beforeData[alphaOffset] === 255 && afterData[alphaOffset] === 255) ||
        beforePixels[index] === afterPixels[index]
      ) {
        continue;
      }
      changedPixels += 1;
    }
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
    ratio: changedPixels / totalPixels,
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
  const screens = new Map<string, string | undefined>();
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
    screens.set(viewport, full);
    for (const field of Object.keys(entry)) manifestFields.add(field);
  }
  if (screens.size === 0) throw new Error(`No screens in ${manifest}`);
  return {
    screenKeys: [...screens.keys()],
    manifestFields,
    async readImage(viewport) {
      const path = join(directory, viewport);
      const full = screens.get(viewport);
      if (full !== undefined) {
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

/** Runs the capture comparison command and returns its process exit code. */
export async function runDesignCaptureDiff(
  arguments_: readonly string[],
  standardError: (message: string) => void = (message) => process.stderr.write(message),
): Promise<number> {
  try {
    const { values } = parseArgs({
      args: [...arguments_],
      options: {
        before: { type: 'string' },
        after: { type: 'string' },
        'before-sha': { type: 'string' },
        'after-sha': { type: 'string' },
        out: { type: 'string' },
        'require-identical': { type: 'boolean' },
      },
    });
    const outputDirectory = values.out;
    if (!outputDirectory) {
      throw new Error('--before, --after and --out must name directories');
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
    const report = { beforeSha, afterSha, ...difference };
    await mkdir(outputDirectory, { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);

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
