/**
 * Round two of the design audit: a revealed secret ended in an ellipsis that hid the rest of it,
 * and a bare field stretched across a wide form. Asserted against the stylesheet.
 */
import { describe, expect, test } from 'bun:test';

import { declarationsFor } from '@lostgradient/component-tooling/test/css-declarations.test-support.ts';

const stylesheet = new URL('./secret-value-field.css', import.meta.url);

describe('SecretValueField stylesheet', () => {
  test('the prefix, the value and the suffix wrap at any character and are never clipped', () => {
    for (const selector of [
      '.cinder-secret-value-field__prefix',
      '.cinder-secret-value-field__suffix',
      '.cinder-secret-value-field__value',
    ]) {
      const part = declarationsFor(stylesheet, selector);
      expect(part.get('white-space')).toBe('normal');
      expect(part.get('overflow-wrap')).toBe('anywhere');
      expect(part.has('overflow')).toBe(false);
      expect(part.has('text-overflow')).toBe(false);
    }
  });

  test('a bare field is bounded, not stretched across a wide form', () => {
    expect(declarationsFor(stylesheet, '.cinder-secret-value-field').get('max-inline-size')).toBe(
      '32rem',
    );
  });
});
