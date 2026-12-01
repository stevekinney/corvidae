import { describe, expect, test } from 'bun:test';

import { assertedViewports, assertedWidths } from './e2e/asserted-widths.ts';

const CAPTURE = '/tmp/design-review/capture';

describe('assertedWidths', () => {
  test('keeps only the desktop width in an ordinary run', () => {
    expect(assertedWidths([375, 768, 1280], {}, undefined)).toEqual([1280]);
  });

  test('keeps the widest width when the list has no desktop width', () => {
    expect(assertedWidths([1440, 1920], {}, undefined)).toEqual([1920]);
    expect(assertedWidths([320, 375], {}, undefined)).toEqual([375]);
  });

  test('also keeps one phone width, in the list’s order, when the page behaves differently there', () => {
    expect(assertedWidths([1920, 1280, 768, 375, 320], { phone: true }, undefined)).toEqual([
      1280, 375,
    ]);
    expect(assertedWidths([320, 1280], { phone: true }, undefined)).toEqual([320, 1280]);
  });

  test('keeps every width while a design-review capture runs', () => {
    expect(assertedWidths([375, 768, 1280], {}, CAPTURE)).toEqual([375, 768, 1280]);
  });
});

describe('assertedViewports', () => {
  test('selects viewports by their width, keeping each viewport whole', () => {
    const viewports = [
      { width: 375, height: 812 },
      { width: 768, height: 1024 },
      { width: 1280, height: 800 },
    ] as const;
    expect(assertedViewports(viewports, {}, undefined)).toEqual([{ width: 1280, height: 800 }]);
    expect(assertedViewports(viewports, { phone: true }, undefined)).toEqual([
      { width: 375, height: 812 },
      { width: 1280, height: 800 },
    ]);
    expect(assertedViewports(viewports, {}, CAPTURE)).toEqual(viewports);
  });

  test('keeps every viewport at a kept width, so theme variants both run', () => {
    const viewports = [
      { width: 375, height: 812, theme: 'light' },
      { width: 1280, height: 800, theme: 'light' },
      { width: 1280, height: 800, theme: 'dark' },
    ] as const;
    expect(assertedViewports(viewports, {}, undefined)).toEqual([viewports[1], viewports[2]]);
  });
});
