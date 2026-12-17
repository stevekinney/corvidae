/**
 * Loupe round four: the date picker's error drew its warning glyph on a line of its own with the
 * message below. The error keeps the glyph and the words on one flex row on the component's own
 * class. happy-dom has no layout engine, so the stylesheet is pinned.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';

import { declarationsFor } from '@lostgradient/component-tooling/test/css.ts';

const css = readFileSync(new URL('./date-picker.css', import.meta.url), 'utf8');

describe('DatePicker error layout', () => {
  test('the glyph and the message share one flex row', () => {
    const error = declarationsFor(css, '.cinder-date-picker__error.cinder-form-field__error');
    expect(error.get('display')).toBe('flex');
    expect(error.get('align-items')).toBe('flex-start');
    expect(error.get('column-gap')).toBe('var(--cinder-space-1-5)');
  });
});
