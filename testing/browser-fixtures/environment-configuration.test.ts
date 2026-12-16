import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureFontOptions } from './environment-configuration.ts';
import { interactionCaptures } from './src/capture-inventory.ts';

const originalVisualDiff = process.env['CINDER_VISUAL_DIFF'];
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

afterEach(() => {
  if (originalVisualDiff === undefined) delete process.env['CINDER_VISUAL_DIFF'];
  else process.env['CINDER_VISUAL_DIFF'] = originalVisualDiff;
  Object.defineProperty(process, 'platform', platform);
});

describe('the bold-capable font reaches only the screenshot tests (COR-3198)', () => {
  it('asks for no launch option outside the visual renderer', () => {
    delete process.env['CINDER_VISUAL_DIFF'];
    expect(captureFontOptions()).toEqual({});
  });

  it('points Chromium at the checked-in fontconfig while capturing on Linux', () => {
    process.env['CINDER_VISUAL_DIFF'] = 'capture';
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const env = captureFontOptions().launchOptions?.env;
    expect(env?.['FONTCONFIG_FILE']).toEndWith('/testing/browser-fixtures/fontconfig/fonts.conf');
  });

  it('leaves the launch environment alone while capturing on macOS, which ignores fontconfig', () => {
    process.env['CINDER_VISUAL_DIFF'] = 'capture';
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    expect(captureFontOptions().launchOptions?.env['FONTCONFIG_FILE']).toBeUndefined();
  });

  it('is requested by every file that captures a screenshot and by no behavioral spec', () => {
    const source = (name: string) => readFileSync(join(import.meta.dirname, 'tests', name), 'utf8');
    const captureFiles = new Set([
      'components-sweep.playwright.ts',
      ...Object.values(interactionCaptures).map(({ spec }) => spec),
    ]);
    for (const name of captureFiles)
      expect(source(name)).toContain('test.use(captureFontOptions())');
    for (const name of ['mega-menu.playwright.ts', 'overlay-positioning.playwright.ts'])
      expect(source(name)).not.toContain('captureFontOptions');
  });
});
