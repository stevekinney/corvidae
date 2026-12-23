import { describe, expect, test } from 'bun:test';

import { selectThemeArm } from './css-support.ts';

describe('selectThemeArm', () => {
  test('replaces every light-dark() with one arm, nested and layered calls included', () => {
    const shadow = '0 1px light-dark(red, blue), 0 2px light-dark(a(b, c), light-dark(d, e))';
    expect(selectThemeArm(shadow, 'dark')).toBe('0 1px blue, 0 2px e');
    expect(selectThemeArm(shadow, 'light')).toBe('0 1px red, 0 2px a(b, c)');
  });

  test('ignores formatting and leaves a value with no light-dark() alone', () => {
    expect(selectThemeArm('color-mix(\n  in oklch,\n  var(--a), var(--b)\n)', 'dark')).toBe(
      'color-mix(in oklch, var(--a), var(--b))',
    );
  });

  test('rejects a call with one argument', () => {
    expect(() => selectThemeArm('light-dark(red)', 'light')).toThrow(/Malformed light-dark/);
  });
});
