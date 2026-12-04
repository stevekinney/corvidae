import type { Page } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createTemporaryDirectory, removeTemporaryPath } from '../temporary-path.ts';
import { screenshotPath, type ArtifactKey } from './artifact-path.ts';
import { throwingRejectionOf } from './promise-outcome.ts';
import {
  captureScreenshot,
  isScreenshotInComponentScope,
  resolveVisualDiffMode,
} from './screenshot.ts';

const key = {
  slug: 'button',
  theme: 'dark',
  viewport: 'tablet',
  fixture: 'disabled',
} satisfies ArtifactKey;

let originalMode: string | undefined;
let originalDirectory: string | undefined;
let originalScope: string | undefined;

beforeEach(() => {
  originalMode = process.env['CINDER_VISUAL_DIFF'];
  originalDirectory = process.env['CINDER_VISUAL_CAPTURE_DIRECTORY'];
  originalScope = process.env['CINDER_TEST_COMPONENTS'];
  delete process.env['CINDER_TEST_COMPONENTS'];
});

afterEach(() => {
  for (const [name, value] of [
    ['CINDER_VISUAL_DIFF', originalMode],
    ['CINDER_VISUAL_CAPTURE_DIRECTORY', originalDirectory],
    ['CINDER_TEST_COMPONENTS', originalScope],
  ] as const) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

function setMode(value: string | undefined): void {
  if (value === undefined) delete process.env['CINDER_VISUAL_DIFF'];
  else process.env['CINDER_VISUAL_DIFF'] = value;
}

function stubPage(render = Buffer.from('png')) {
  const screenshot = mock(async (options: Parameters<Page['screenshot']>[0]) => {
    if (options?.path === undefined) throw new Error('Expected a screenshot output path');
    await writeFile(options.path, render);
    return render;
  });
  return {
    page: {
      addStyleTag: async () => {},
      evaluate: async () => {},
      getByTestId: mock(() => ({})),
      screenshot,
    } as unknown as Page,
    screenshot,
  };
}

describe('resolveVisualDiffMode', () => {
  it.each(['off', 'capture'] as const)('accepts %s', (mode) => {
    setMode(mode);
    expect(resolveVisualDiffMode()).toBe(mode);
  });

  it.each(['block', 'report'] as const)(
    'falls back from retired %s mode with a warning',
    (mode) => {
      const warning = spyOn(process, 'emitWarning').mockImplementation(() => undefined);
      try {
        setMode(mode);
        expect(resolveVisualDiffMode()).toBe('off');
        expect(warning).toHaveBeenCalledWith(
          expect.stringContaining("(off | capture). Falling back to 'off'."),
        );
      } finally {
        warning.mockRestore();
      }
    },
  );
});

describe('captureScreenshot', () => {
  it('writes an off-mode PNG for manual review', async () => {
    setMode('off');
    const temporaryDirectory = createTemporaryDirectory('screenshot-mode');
    const originalCwd = process.cwd();
    const { page, screenshot } = stubPage();
    try {
      process.chdir(temporaryDirectory);
      const path = screenshotPath(key);
      await captureScreenshot(page, key);
      expect(screenshot).toHaveBeenCalledWith({
        path,
        fullPage: false,
        animations: 'disabled',
        caret: 'hide',
      });
      expect(await readFile(path)).toEqual(Buffer.from('png'));
    } finally {
      process.chdir(originalCwd);
      removeTemporaryPath(temporaryDirectory);
    }
  });

  it('requires a capture directory in capture mode', async () => {
    setMode('capture');
    delete process.env['CINDER_VISUAL_CAPTURE_DIRECTORY'];
    const { page, screenshot } = stubPage();
    expect(await throwingRejectionOf(captureScreenshot(page, key))).toThrow(
      'CINDER_VISUAL_CAPTURE_DIRECTORY',
    );
    expect(screenshot).not.toHaveBeenCalled();
  });

  it('writes the named capture PNG without consulting a baseline', async () => {
    setMode('capture');
    const directory = createTemporaryDirectory('screenshot-capture');
    const { page, screenshot } = stubPage();
    try {
      process.env['CINDER_VISUAL_CAPTURE_DIRECTORY'] = directory;
      const path = join(directory, 'button', 'dark-tablet-disabled.png');
      await captureScreenshot(page, key);
      expect(screenshot).toHaveBeenCalledWith({
        path,
        fullPage: false,
        scale: 'css',
        animations: 'disabled',
        caret: 'hide',
      });
      expect(await readFile(path)).toEqual(Buffer.from('png'));
    } finally {
      removeTemporaryPath(directory);
    }
  });
});

describe('isScreenshotInComponentScope', () => {
  it('keeps component filtering for targeted fixture checks', () => {
    const known = new Set(['badge', 'button']);
    expect(isScreenshotInComponentScope('button', 'button', known)).toBe(true);
    expect(isScreenshotInComponentScope('badge', 'button', known)).toBe(false);
  });
});
