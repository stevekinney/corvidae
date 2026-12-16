import { afterEach, describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { withCaptureFont } from './environment-configuration.ts';
import { interactionCaptures } from './src/capture-inventory.ts';

const originalVisualDiff = process.env['CINDER_VISUAL_DIFF'];
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

afterEach(() => {
  if (originalVisualDiff === undefined) delete process.env['CINDER_VISUAL_DIFF'];
  else process.env['CINDER_VISUAL_DIFF'] = originalVisualDiff;
  Object.defineProperty(process, 'platform', platform);
});

describe('the bold-capable font reaches only the screenshot tests (COR-3198)', () => {
  const configured = { args: ['--disable-skia-runtime-opts'], env: { KEEP: '1' } };

  it('leaves the configured launch options alone outside the visual renderer', () => {
    delete process.env['CINDER_VISUAL_DIFF'];
    expect(withCaptureFont(configured)).toBe(configured);
  });

  it('adds the checked-in fontconfig to the configured options on Linux, keeping every argument and variable', () => {
    process.env['CINDER_VISUAL_DIFF'] = 'capture';
    Object.defineProperty(process, 'platform', { value: 'linux' });
    const merged = withCaptureFont(configured);
    expect(merged.args).toEqual(['--disable-skia-runtime-opts']);
    expect(merged.env?.['KEEP']).toBe('1');
    expect(merged.env?.['FONTCONFIG_FILE']).toEndWith(
      '/testing/browser-fixtures/fontconfig/fonts.conf',
    );
    const inherited = withCaptureFont({ args: ['--x'] });
    expect(inherited.args).toEqual(['--x']);
    expect(inherited.env?.['FONTCONFIG_FILE']).toEndWith('fonts.conf');
  });

  it('adds no fontconfig on macOS, which ignores it', () => {
    process.env['CINDER_VISUAL_DIFF'] = 'capture';
    Object.defineProperty(process, 'platform', { value: 'darwin' });
    expect(withCaptureFont(configured).env?.['FONTCONFIG_FILE']).toBeUndefined();
    expect(withCaptureFont(configured).args).toEqual(['--disable-skia-runtime-opts']);
  });

  it('is requested by every file that captures a screenshot and by no behavioral spec', () => {
    const source = (name: string) => readFileSync(join(import.meta.dirname, 'tests', name), 'utf8');
    const captureFiles = new Set([
      'components-sweep.playwright.ts',
      ...Object.values(interactionCaptures).map(({ spec }) => spec),
    ]);
    for (const name of captureFiles)
      expect(source(name)).toContain("from './capture-font-test.ts'");
    for (const name of ['mega-menu.playwright.ts', 'overlay-positioning.playwright.ts'])
      expect(source(name)).not.toContain('capture-font-test');
  });
});
